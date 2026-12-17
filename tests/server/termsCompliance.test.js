import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

import { createApp } from '../../server/src/index.js';
import { createZoteroOAuth } from '../../lib/auth/zoteroOAuth.js';
import { createAuditSources } from '../../lib/audit/auditSources.js';
import { validateAssessment } from '../../lib/audit/assessment.js';
import { sourceVerdict } from '../../lib/audit/verdicts.js';
import { createCitationImport } from '../../lib/citation-import/citationImport.js';
import { createGrobid, parseGrobidReferences } from '../../lib/citation-import/grobid.js';
import { MAX_UPLOAD_BYTES, readManuscript } from '../../lib/documents/auditDocument.js';
import { createEvidenceJudgments } from '../../lib/evidence/evidenceJudgments.js';
import { createTypeSafeClient, evidenceHash } from '../../lib/models/typesafeClient.js';
import { createPaperIdResolver, parseNberInput } from '../../lib/papers/paperIdResolver.js';
import { fetchCompactEmbeddings } from '../../lib/papers/embeddings.js';
import { packStanceBatches } from '../../lib/papers/stanceClassifier.js';
import { TTLCache } from '../../lib/shared/cache.js';
import { createDefaultS2Client, getAuditService } from '../../lib/setup.js';
import { buildAuditExport } from '../../frontend/src/audit/auditState.js';
import { DEMO_PAPERS, isDemoMode } from '../../frontend/src/graph/demoCatalog.js';
import { DISCOVER_DEMOS } from '../../frontend/src/discover/discoverDemoCatalog.js';
import vercelZotero from '../../api/zotero/[action].js';
import vercelImport from '../../api/import/[action].js';
import vercelAudit from '../../api/audit/[action].js';
import vercelSearch from '../../api/search/[action].js';
import vercelPaper from '../../api/paper/[paperId].js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function walkJs(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJs(full, out);
    else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

function makeOAuthEnv(extra = {}) {
  return {
    ZOTERO_MODE: 'oauth',
    ZOTERO_OAUTH_ORIGIN: 'https://groundwork.avijmahajan.com',
    ZOTERO_SESSION_SECRET: SECRET,
    ZOTERO_CLIENT_KEY: 'client-key',
    ZOTERO_CLIENT_SECRET: 'client-secret',
    APP_AUTH_MODE: 'zotero',
    ZOTERO_ALLOWED_USERS: '42',
    ...extra,
  };
}

function mockRes() {
  const headers = new Map();
  let statusCode = 200;
  let body = null;
  return {
    setHeader(k, v) { headers.set(k.toLowerCase(), v); },
    getHeader(k) { return headers.get(k.toLowerCase()); },
    status(code) { statusCode = code; return this; },
    json(data) { body = data; return this; },
    send(data) { body = data; return this; },
    get result() { return { status: statusCode, headers, body }; },
  };
}

function extractCookies(setCookieHeader) {
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : setCookieHeader ? [setCookieHeader] : [];
  return list.map(raw => raw.split(';')[0]).join('; ');
}

// ============================================================================
// 1. Out-of-scope static & route invariants (TOS Sections 1, 2, 4A, 4C)
// ============================================================================

test('TOS 2 & 4C: server, lib, and api code never writes manuscripts/data to disk or uses a database', () => {
  const serverFiles = [
    ...walkJs(path.join(ROOT, 'server')),
    ...walkJs(path.join(ROOT, 'lib')),
    ...walkJs(path.join(ROOT, 'api')),
  ];
  assert.ok(serverFiles.length > 10, 'expected server/lib/api source files');
  const forbidden = /\b(writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|mkdir|mkdirSync|mkdtemp|mkdtempSync)\b|from\s+['"](?:pg|sqlite3|better-sqlite3|mongoose|prisma|@prisma\/client|@supabase\/supabase-js|redis|ioredis|@anthropic-ai\/sdk|openai)['"]/;
  for (const file of serverFiles) {
    const src = fs.readFileSync(file, 'utf8');
    const match = src.match(forbidden);
    assert.equal(match, null, `Disallowed persistence/DB/LLM-writer reference "${match?.[0]}" found in ${path.relative(ROOT, file)}`);
  }
});

test('TOS 4A: frontend never persists manuscripts, carts, or audit results in localStorage, sessionStorage, indexedDB, or cookies', () => {
  const frontendFiles = walkJs(path.join(ROOT, 'frontend/src'));
  assert.ok(frontendFiles.length > 10, 'expected frontend source files');
  for (const file of frontendFiles) {
    const rel = path.relative(ROOT, file);
    const src = fs.readFileSync(file, 'utf8');
    // Strip single-line comments before scanning.
    const code = src.replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(code, /\blocalStorage\b/, `localStorage must not be used (${rel})`);
    assert.doesNotMatch(code, /\bindexedDB\b/, `indexedDB must not be used (${rel})`);
    assert.doesNotMatch(code, /\bdocument\.cookie\b/, `document.cookie must not be written (${rel})`);
    if (/\bsessionStorage\b/.test(code)) {
      assert.equal(rel, 'frontend/src/citation-import/grobidWarmup.js', `sessionStorage is only allowed for GROBID warmup timestamp, found in ${rel}`);
      assert.match(code, /litgraph-grobid-warmed-at/, 'grobidWarmup must only store the warmup timestamp key');
    }
  }
});

test('TOS 2: out-of-scope endpoints (review generation, PDF chat, rewriting, general paper search) are not exposed', async t => {
  const unexpectedS2 = () => { throw new Error('Out-of-scope endpoint must not call Semantic Scholar'); };
  const server = createApp({
    s2Client: { getPaper: unexpectedS2, getCitations: unexpectedS2, getReferences: unexpectedS2 },
    logger: { error() {}, debug() {} },
  }).listen(0, '127.0.0.1');
  await once(server, 'listening'); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  for (const route of ['/api/review', '/api/review/draft', '/api/chat', '/api/rewrite', '/api/search', '/api/paper/search', '/api/paper/search/match', '/api/paper/autocomplete', '/api/paper/batch']) {
    const res = await fetch(`${base}${route}`);
    assert.ok([400, 404, 405].includes(res.status), `Expected ${route} to be rejected (400/404/405), got ${res.status}`);
  }
});

// ============================================================================
// 2. Cache-Control: no-store across all auth, import, and audit responses (TOS 4A)
// ============================================================================

test('TOS 4A: every auth, bibliography import, and citation-checking response carries Cache-Control: no-store (including errors)', async t => {
  const oauth = createZoteroOAuth({ env: makeOAuthEnv() });
  const server = createApp({
    zoteroOAuth: oauth,
    logger: { error() {}, debug() {} },
  }).listen(0, '127.0.0.1');
  await once(server, 'listening'); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const cases = [
    ['GET', '/api/zotero/status'],
    ['GET', '/api/zotero/unknown'],
    ['GET', '/api/zotero/start'],
    ['GET', '/api/zotero/disconnect'],
    ['GET', '/api/import/status'],
    ['POST', '/api/import/extract', '{bad json'],
    ['GET', '/api/import/save'],
    ['GET', '/api/audit/status'],
    ['POST', '/api/audit/extract', '{bad json'],
    ['GET', '/api/audit/check'],
  ];

  for (const [method, route, body] of cases) {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body,
    });
    assert.equal(
      res.headers.get('cache-control'),
      'no-store',
      `${method} ${route} (status ${res.status}) must set Cache-Control: no-store`,
    );
  }

  // Also verify 413 Payload Too Large responses carry Cache-Control: no-store
  const openServer = createApp({ logger: { error() {}, debug() {} } }).listen(0, '127.0.0.1');
  await once(openServer, 'listening'); t.after(() => openServer.close());
  const openBase = `http://127.0.0.1:${openServer.address().port}`;
  const hugeJson = JSON.stringify({ data: 'x'.repeat(4.5 * 1024 * 1024) });
  for (const route of ['/api/import/extract', '/api/audit/extract']) {
    const res = await fetch(`${openBase}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: hugeJson,
    });
    assert.equal(res.status, 413);
    assert.equal(res.headers.get('cache-control'), 'no-store', `${route} 413 must set Cache-Control: no-store`);
  }

  // Also verify Vercel serverless handlers set Cache-Control: no-store
  for (const [label, fn, req] of [
    ['vercel zotero', vercelZotero, { method: 'GET', query: { action: 'status' }, headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } }],
    ['vercel import', vercelImport, { method: 'GET', query: { action: 'status' }, headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } }],
    ['vercel audit', vercelAudit, { method: 'POST', query: { action: 'extract' }, headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' }, body: 'null' }],
    ['vercel search', vercelSearch, { method: 'GET', query: { action: 'papers' }, headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } }],
    ['vercel paper', vercelPaper, { method: 'GET', query: { paperId: 'a', unknown: '1' }, headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } }],
  ]) {
    const res = mockRes();
    await fn(req, res);
    assert.equal(res.result.headers.get('cache-control'), 'no-store', `${label} must set Cache-Control: no-store`);
  }
});

// ============================================================================
// 3. Zotero OAuth scope, AES-256-GCM cookie, 8h/10m expiry, revocation & allowlist (TOS 4B)
// ============================================================================

test('TOS 4B: Zotero OAuth enforces personal-library scope, encrypted HttpOnly cookies, 10m/8h expiry, allowlist, and key revocation', async () => {
  let clock = 1_700_000_000_000;
  const revokedKeys = [];
  const fetchImpl = async (url, init = {}) => {
    const href = String(url);
    if (href === 'https://www.zotero.org/oauth/request') {
      return new Response('oauth_token=req-tok&oauth_token_secret=req-sec&oauth_callback_confirmed=true', { status: 200 });
    }
    if (href === 'https://www.zotero.org/oauth/access') {
      const auth = String(init.headers?.Authorization || '');
      const denied = auth.includes('denied-verifier');
      return new Response(
        denied
          ? 'oauth_token=unlisted&oauth_token_secret=secret-unlisted-key&userID=999&username=intruder'
          : 'oauth_token=allowed&oauth_token_secret=secret-zotero-key-42&userID=42&username=researcher',
        { status: 200 },
      );
    }
    if (href.startsWith('https://api.zotero.org/keys/') && init.method === 'DELETE') {
      revokedKeys.push(href.slice('https://api.zotero.org/keys/'.length));
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected OAuth upstream URL: ${href}`);
  };

  const oauth = createZoteroOAuth({ env: makeOAuthEnv(), fetchImpl, now: () => clock });
  const hostHeaders = { host: 'groundwork.avijmahajan.com', origin: 'https://groundwork.avijmahajan.com' };

  // Start flow with write access
  const startRes = mockRes();
  await oauth.handle({ method: 'POST', headers: hostHeaders, body: { write: true } }, startRes, 'start');
  assert.equal(startRes.result.status, 200);
  const authUrl = new URL(startRes.result.body.authorizeUrl);
  assert.equal(authUrl.origin, 'https://www.zotero.org');
  assert.equal(authUrl.pathname, '/oauth/authorize');
  assert.equal(authUrl.searchParams.get('library_access'), '1');
  assert.equal(authUrl.searchParams.get('write_access'), '1');
  assert.equal(authUrl.searchParams.get('notes_access'), '0', 'Must not request Zotero notes access');
  assert.equal(authUrl.searchParams.get('all_groups'), 'none', 'Must not request Zotero group library access');

  // Verify 10-minute handshake cookie flags and encryption
  const flowSetCookie = startRes.result.headers.get('set-cookie')[0];
  assert.match(flowSetCookie, /^__Host-litgraph-zotero-flow=/);
  assert.match(flowSetCookie, /HttpOnly/);
  assert.match(flowSetCookie, /Secure/);
  assert.match(flowSetCookie, /SameSite=Lax/);
  assert.match(flowSetCookie, /Max-Age=600/);
  assert.doesNotMatch(flowSetCookie, /req-tok|req-sec/, 'Handshake secret must be encrypted');

  const flowCookie = extractCookies(startRes.result.headers.get('set-cookie'));

  // Handshake expires strictly after 10 minutes
  clock += 10 * 60 * 1000 + 1;
  const expiredCbRes = mockRes();
  await oauth.handle({
    method: 'GET',
    headers: { host: 'groundwork.avijmahajan.com', cookie: flowCookie },
    query: { oauth_token: 'req-tok', oauth_verifier: 'ok-verifier' },
  }, expiredCbRes, 'callback');
  assert.equal(expiredCbRes.result.status, 400);

  // Reset clock to valid window; test unlisted account gets revoked immediately and receives no session
  clock = 1_700_000_005_000;
  const deniedRes = mockRes();
  await oauth.handle({
    method: 'GET',
    headers: { host: 'groundwork.avijmahajan.com', cookie: flowCookie },
    query: { oauth_token: 'req-tok', oauth_verifier: 'denied-verifier' },
  }, deniedRes, 'callback');
  assert.equal(deniedRes.result.status, 400);
  assert.deepEqual(revokedKeys, ['secret-unlisted-key'], 'Unlisted user key must be revoked immediately');

  // Allowed user completes handshake -> 8-hour encrypted session cookie
  const cbRes = mockRes();
  await oauth.handle({
    method: 'GET',
    headers: { host: 'groundwork.avijmahajan.com', cookie: flowCookie },
    query: { oauth_token: 'req-tok', oauth_verifier: 'ok-verifier' },
  }, cbRes, 'callback');
  assert.equal(cbRes.result.status, 200);
  const cbCookies = cbRes.result.headers.get('set-cookie');
  const sessionSetCookie = cbCookies.find(c => c.startsWith('__Host-litgraph-zotero-session='));
  assert.ok(sessionSetCookie, 'Expected __Host-litgraph-zotero-session cookie');
  assert.match(sessionSetCookie, /HttpOnly/);
  assert.match(sessionSetCookie, /Secure/);
  assert.match(sessionSetCookie, /SameSite=Lax/);
  assert.match(sessionSetCookie, /Max-Age=28800/, 'Session cookie must expire after 8 hours (28800s)');
  assert.doesNotMatch(sessionSetCookie, /secret-zotero-key-42|researcher/, 'Session cookie must be encrypted');

  const sessionCookie = sessionSetCookie.split(';')[0];

  // Status never exposes apiKey and stays connected just before 8 hours
  clock += 8 * 60 * 60 * 1000 - 1000;
  const statusValid = oauth.status({ headers: { host: 'groundwork.avijmahajan.com', cookie: sessionCookie } });
  assert.equal(statusValid.connected, true);
  assert.equal(statusValid.userId, '42');
  assert.equal(JSON.stringify(statusValid).includes('secret-zotero-key-42'), false, 'Status must never leak Zotero API key');

  // Session expires strictly after 8 hours
  clock += 2000;
  const statusExpired = oauth.status({ headers: { host: 'groundwork.avijmahajan.com', cookie: sessionCookie } });
  assert.equal(statusExpired.connected, false);

  // Rewind within 8h window and verify disconnect revokes the key and clears cookies
  clock -= 5000;
  const discRes = mockRes();
  await oauth.handle({
    method: 'POST',
    headers: { ...hostHeaders, cookie: sessionCookie },
  }, discRes, 'disconnect');
  assert.equal(discRes.result.status, 200);
  assert.ok(revokedKeys.includes('secret-zotero-key-42'), 'Disconnect must revoke key on Zotero API');
  const cleared = discRes.result.headers.get('set-cookie');
  assert.ok(cleared.some(c => c.startsWith('__Host-litgraph-zotero-session=;') && c.includes('Max-Age=0')));
  assert.ok(cleared.some(c => c.startsWith('__Host-litgraph-zotero-flow=;') && c.includes('Max-Age=0')));
});

test('TOS 4B: Zotero writes are confined to newly created collections, reuse existing DOI items, and never upload manuscript PDFs', async () => {
  const writes = [];
  const existingItem = {
    key: 'EXIST001',
    version: 7,
    data: { itemType: 'journalArticle', title: 'Existing Paper', DOI: '10.1000/test-doi', collections: ['PRIORCOL'] },
  };
  const createdCollections = new Set();

  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    assert.ok(['api.zotero.org', 'api.crossref.org', 'api.datacite.org'].includes(u.hostname), `Disallowed host: ${u.hostname}`);
    assert.doesNotMatch(u.pathname, /\/file\b|attachment/i, 'Groundwork must never upload files/attachments to Zotero');

    if (u.hostname === 'api.zotero.org') {
      const method = init.method || 'GET';
      if (method === 'GET' && u.pathname.includes('/collections/')) {
        const key = u.pathname.split('/').pop();
        return createdCollections.has(key)
          ? new Response(JSON.stringify({ key, data: { name: 'My Draft Refs' } }), { status: 200 })
          : new Response('', { status: 404 });
      }
      if (method === 'POST' && u.pathname.endsWith('/collections')) {
        const payload = JSON.parse(init.body);
        createdCollections.add(payload[0].key);
        writes.push({ method, path: u.pathname, payload });
        return new Response(JSON.stringify({ successful: { 0: payload[0] } }), { status: 200 });
      }
      if (method === 'GET' && /\/items\/[A-Z0-9]{8}$/.test(u.pathname)) {
        return new Response('', { status: 404 });
      }
      if (method === 'GET' && u.pathname.endsWith('/items')) {
        return new Response(JSON.stringify([existingItem]), { status: 200 });
      }
      if (method === 'PATCH' && u.pathname.endsWith('/items/EXIST001')) {
        const payload = JSON.parse(init.body);
        writes.push({ method, path: u.pathname, payload, headers: init.headers });
        return new Response(null, { status: 204 });
      }
    }
    throw new Error(`Unexpected request: ${init.method || 'GET'} ${u.href}`);
  };

  const imports = createCitationImport({ session: { userId: '42', apiKey: 'secret' }, fetchImpl });
  const importId = '11111111-1111-4111-8111-111111111111';

  // Cannot save before creating Groundwork's own collection
  await assert.rejects(
    () => imports.save({ importId, doi: '10.1000/test-doi' }),
    /Create the import collection first/,
  );

  const col = await imports.collection({ importId, name: 'My Draft Refs' });
  const saved = await imports.save({ importId, doi: '10.1000/test-doi' });

  assert.equal(saved.reused, true);
  assert.equal(saved.key, 'EXIST001');
  const patch = writes.find(w => w.method === 'PATCH');
  assert.ok(patch, 'Expected PATCH to add existing DOI item to new collection');
  assert.deepEqual(Object.keys(patch.payload), ['collections'], 'Existing item metadata must never be overwritten');
  assert.deepEqual(patch.payload.collections, ['PRIORCOL', col.key], 'Prior collection memberships must be preserved');
  assert.equal(patch.headers['If-Unmodified-Since-Version'], '7');
});

// ============================================================================
// 4. Transient server-side cache TTLs, caps, and cross-user isolation (TOS 4C)
// ============================================================================

test('TOS 4C: metadata caches use 10-minute TTL and TypeSafe judgment cache uses 5-minute TTL, max 128 entries, SHA-256 key', async () => {
  const s2 = createDefaultS2Client({ logger: { debug() {}, error() {} } });
  const resolver = createPaperIdResolver({ s2Client: s2, logger: { debug() {}, error() {} } });
  assert.equal(s2._internals.cache.ttlMs, 10 * 60 * 1000, 'Semantic Scholar cache TTL must be 10 minutes');
  assert.equal(resolver._internals.cache.ttlMs, 10 * 60 * 1000, 'NBER resolver cache TTL must be 10 minutes');
  assert.match(evidenceHash({ claim: 'x' }), /^[a-f0-9]{64}$/, 'evidenceHash must be a SHA-256 hex digest');

  // Verify 5-minute TTL expiry AND 128-entry cap in TypeSafe client cache.
  let clock = 1_700_000_000_000;
  let upstreamCalls = 0;
  const ts = createTypeSafeClient({
    apiKey: 'ts-key',
    now: () => clock,
    fetchImpl: async () => {
      upstreamCalls++;
      return new Response(JSON.stringify({
        model: 'jev-1.13.0',
        answers: {
          q1: { type: 'choice', choice: 'supported', confidence: 0.9, probabilities: { supported: 0.9, contradicted: 0.1 } },
        },
      }), { status: 200 });
    },
  });
  const q = { q1: { type: 'choice', criteria: { supported: 'yes', contradicted: 'no' } } };
  for (let i = 0; i < 129; i++) {
    await ts.evaluate({ state: { i }, questions: q });
  }
  assert.equal(upstreamCalls, 129);
  // Entry 128 is still cached just before 5 minutes (no new upstream call)
  clock += 5 * 60 * 1000 - 1000;
  const hitRes = await ts.evaluate({ state: { i: 128 }, questions: q });
  assert.equal(hitRes.cacheHit, true);
  assert.equal(upstreamCalls, 129);
  // Entry 128 expires strictly after 5 minutes (triggers new upstream call)
  clock += 2000;
  const expiredRes = await ts.evaluate({ state: { i: 128 }, questions: q });
  assert.notEqual(expiredRes.cacheHit, true);
  assert.equal(upstreamCalls, 130);
  // Re-verify 128-entry cap eviction with a fresh clock window
  clock += 10_000;
  for (let i = 200; i < 329; i++) {
    await ts.evaluate({ state: { i }, questions: q });
  }
  const beforeEvictCheck = upstreamCalls;
  const evictedRes = await ts.evaluate({ state: { i: 200 }, questions: q });
  assert.notEqual(evictedRes.cacheHit, true);
  assert.equal(upstreamCalls, beforeEvictCheck + 1);
});

test('TOS 4C: getAuditService isolates source lookups per request/session and never shares caches across users', () => {
  const oauth = createZoteroOAuth({ env: makeOAuthEnv({ ZOTERO_ALLOWED_USERS: '101,202' }) });
  // Create two distinct sessions by stubbing oauth.session
  const fakeOauth = {
    session(req) { return req.user; },
  };
  const svcA = getAuditService({ user: { userId: '101', apiKey: 'key-A' } }, { oauth: fakeOauth });
  const svcB = getAuditService({ user: { userId: '202', apiKey: 'key-B' } }, { oauth: fakeOauth });
  assert.notEqual(svcA, svcB, 'Each user/request must receive an isolated audit service and source cache');
  assert.equal(oauth.status({ headers: { host: 'groundwork.avijmahajan.com' } }).connected, false);
});

// ============================================================================
// 5. Strict external host allowlist, upload/excerpt limits, fidelity & no secret leaks (TOS 2, 4D)
// ============================================================================

test('TOS 2 & 4D: source retrieval never scrapes publisher URLs, never forwards Zotero keys on redirects, and blocks arbitrary hosts', async () => {
  const fetched = [];
  const sources = createAuditSources({
    mode: 'oauth',
    apiKey: 'secret-user-key',
    userId: '42',
    groupId: '',
    fetchImpl: async (url, init = {}) => {
      const u = new URL(String(url));
      fetched.push({ host: u.hostname, path: u.pathname, headers: init.headers || {} });
      if (u.hostname === 'api.zotero.org' && u.pathname.endsWith('/items')) {
        return new Response(JSON.stringify([{
          key: 'ITEM0001',
          data: { itemType: 'journalArticle', title: 'Paywalled Paper', DOI: '10.1016/j.example.2024.01', url: 'https://www.sciencedirect.com/science/article/pii/S0001' },
        }]), { status: 200 });
      }
      if (u.hostname === 'api.zotero.org' && u.pathname.endsWith('/children')) {
        return new Response(JSON.stringify([{
          key: 'ATT00001',
          data: { itemType: 'attachment', contentType: 'application/pdf', url: 'https://www.sciencedirect.com/pdf/S0001.pdf' },
        }]), { status: 200 });
      }
      if (u.hostname === 'api.zotero.org' && u.pathname.endsWith('/file')) {
        // Malicious/unexpected redirect to a non-Zotero/non-AWS host must be rejected.
        return new Response('', { status: 302, headers: { location: 'https://publisher-scrape.example.com/paper.pdf' } });
      }
      throw new Error(`Unexpected fetch to ${u.href}`);
    },
  });

  const result = await sources.resolve({
    id: 'R1',
    title: 'Paywalled Paper',
    doi: '10.1016/j.example.2024.01',
    bibliography: 'Author (2024). Paywalled Paper. https://www.sciencedirect.com/science/article/pii/S0001',
  });

  assert.equal(result.status, 'unavailable');
  assert.ok(fetched.every(f => f.host === 'api.zotero.org'), `Must never fetch publisher domains; fetched: ${JSON.stringify(fetched)}`);
  assert.ok(result.warnings.some(w => /Unexpected Zotero storage redirect/.test(w)));

  // Also confirm valid Zotero S3 redirect strips the Zotero-API-Key header
  const redirectHeaders = [];
  const sourcesS3 = createAuditSources({
    mode: 'oauth',
    apiKey: 'secret-user-key',
    userId: '42',
    groupId: '',
    fetchImpl: async (url, init = {}) => {
      const u = new URL(String(url));
      if (u.hostname === 'api.zotero.org' && u.pathname.endsWith('/items')) {
        return new Response(JSON.stringify([{ key: 'ITEM0002', data: { itemType: 'journalArticle', title: 'S3 Paper', DOI: '10.1000/s3' } }]), { status: 200 });
      }
      if (u.hostname === 'api.zotero.org' && u.pathname.endsWith('/children')) {
        return new Response(JSON.stringify([{ key: 'ATT00002', data: { itemType: 'attachment', contentType: 'application/pdf' } }]), { status: 200 });
      }
      if (u.hostname === 'api.zotero.org' && u.pathname.endsWith('/file')) {
        return new Response('', { status: 302, headers: { location: 'https://zotero.s3.amazonaws.com/signed-pdf' } });
      }
      if (u.hostname === 'zotero.s3.amazonaws.com') {
        redirectHeaders.push(init.headers || {});
        return new Response('', { status: 404 });
      }
      throw new Error(`Unexpected fetch: ${u.href}`);
    },
  });
  await sourcesS3.resolve({ id: 'R2', title: 'S3 Paper', doi: '10.1000/s3', bibliography: 'S3 Paper' });
  assert.equal(redirectHeaders.length, 1);
  assert.equal(redirectHeaders[0]['Zotero-API-Key'], undefined, 'Zotero API key must never be forwarded to storage redirects');

  // NBER resolver rejects custom ports / non-NBER hosts and always normalizes to https://www.nber.org/papers/<id>
  assert.equal(parseNberInput('NBER:https://evil.example.com/papers/w12345'), null);
  assert.equal(parseNberInput('NBER:https://www.nber.org:8443/papers/w12345'), null);
  assert.equal(parseNberInput('NBER:http://nber.org/papers/w12345')?.nberUrl, 'https://www.nber.org/papers/w12345');
});

test('TOS 4D: 3 MB PDF upload cap, 80-reference cap, and bounded TypeSafe excerpt budget are strictly enforced', async () => {
  assert.equal(MAX_UPLOAD_BYTES, 3 * 1024 * 1024);
  const oversized = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(MAX_UPLOAD_BYTES + 1, 0x41)]).toString('base64');

  // Audit manuscript reader rejects > 3 MB
  await assert.rejects(() => readManuscript({ file: { name: 'big.pdf', base64: oversized } }), /3 MB/);

  // Import GROBID client rejects > 3 MB
  const grobid = createGrobid({ env: { GROBID_API_URL: 'https://grobid.example.com', EXTRACTION_API_KEY: 'k' } });
  await assert.rejects(() => grobid.extract({ name: 'big.pdf', base64: oversized }), /3 MB/);

  // Bibliography parser rejects > 80 references (applies to both import and audit)
  const refs81 = Array.from({ length: 81 }, (_, i) => `<biblStruct><note type="raw_reference">Author ${i} (2024). Title ${i}.</note></biblStruct>`).join('');
  assert.throws(
    () => parseGrobidReferences(`<TEI><text><back><listBibl>${refs81}</listBibl></back></text></TEI>`),
    /at most 80 references/,
  );

  // TypeSafe client rejects unbounded payloads (> 24 KB) and evidenceJudgments packs batches <= 20 KB
  const ts = createTypeSafeClient({ apiKey: 'ts-key', fetchImpl: async () => { throw new Error('must not fetch'); } });
  await assert.rejects(
    () => ts.evaluate({ state: { text: 'a'.repeat(25_000) }, questions: { q1: { type: 'noul' } } }),
    /exceeds evidence budget/,
  );

  const batchSizes = [];
  const judgments = createEvidenceJudgments({
    client: createTypeSafeClient({
      apiKey: 'ts-key',
      fetchImpl: async (_url, init) => {
        batchSizes.push(Buffer.byteLength(init.body));
        const req = JSON.parse(init.body);
        const answers = Object.fromEntries(Object.keys(req.questions).map(id => [
          id,
          { type: 'choice', choice: 'insufficient_evidence', confidence: 0.9, probabilities: { supported: 0.03, partially_supported: 0.03, contradicted: 0.04, insufficient_evidence: 0.9 } },
        ]));
        return new Response(JSON.stringify({ model: 'jev-1.13.0', answers }), { status: 200 });
      },
    }),
  });
  const manyPassages = Array.from({ length: 12 }, (_, i) => ({ page: i + 1, text: `Passage ${i} ` + 'word '.repeat(500) }));
  await judgments.judgeClaim({ claim: 'Test claim about methodology.', passages: manyPassages });
  assert.ok(batchSizes.length >= 2, 'Large excerpt sets must be split into bounded batches');
  assert.ok(batchSizes.every(b => b <= 24_000), `Every TypeSafe batch must stay bounded, saw ${batchSizes}`);
});

test('TOS 2: missing full text stays unverified, quotes are verbatim & uncertified-page-labeled, and no prose rewrites are generated', () => {
  const claim = { id: 'C1', text: 'Smith (2020) found a 10% effect.', referenceIds: ['R1'] };
  const unavailablePacket = { referenceId: 'R1', status: 'unavailable', title: 'Smith 2020', passages: [], warnings: ['Full text unavailable.'] };

  // Even if a checker claims "supported", validateAssessment forces insufficient_evidence when full text is unavailable.
  const validated = validateAssessment(
    {
      assessments: [{ referenceId: 'R1', status: 'supported', explanation: 'Looks right', evidence: [{ quote: '10% effect found in sample.', page: 1 }] }],
      combined: { status: 'supported', explanation: 'All good' },
    },
    claim,
    [unavailablePacket],
  );
  assert.equal(validated.assessments[0].status, 'insufficient_evidence');
  assert.equal(validated.combined.status, 'insufficient_evidence');

  // Available passage produces verbatim quote, empty suggestedRevision, and explicit non-certified page locator.
  const passageText = 'In our randomized sample, the treatment increased retention by 10% over baseline.';
  const verdict = sourceVerdict('R1', [{ page: 4, text: passageText }], [{ id: 'p1', choice: 'supported', confidence: 0.92 }], 0.6);
  assert.equal(verdict.suggestedRevision, '', 'Groundwork must not generate prose rewrites');
  assert.equal(verdict.evidence[0].quote, passageText);
  assert.match(verdict.explanation, /read the quoted passages before relying on it/i);

  const availValidated = validateAssessment(
    { assessments: [verdict], combined: { status: 'supported', explanation: 'Supported' } },
    claim,
    [{ referenceId: 'R1', status: 'available', title: 'Smith 2020', sha256: 'abc', passages: [{ page: 4, text: passageText }], warnings: [] }],
  );
  assert.equal(availValidated.assessments[0].evidence[0].locatorType, 'PDF page (printed pagination not verified)');

  const exported = buildAuditExport({ manuscript: { filename: 'draft.pdf' }, references: [], claims: [] }, {});
  assert.match(exported.scope, /PDF page indices are not verified printed page numbers/i);
  assert.match(exported.scope, /Scientific experiments are not independently validated/i);
});

test('TOS 4D: server errors and operational logs never leak manuscript contents, Zotero keys, or query-string secrets', async t => {
  const logs = [];
  const originalConsoleError = console.error;
  console.error = (...args) => logs.push(JSON.stringify(args));
  t.after(() => { console.error = originalConsoleError; });

  const manuscriptSentinel = 'CONFIDENTIAL_UNPUBLISHED_MANUSCRIPT_SENTINEL_XYZ';
  const secretKeySentinel = 'ZOTERO_SECRET_KEY_SENTINEL_999';
  const queryTokenSentinel = 'OAUTH_VERIFIER_SENTINEL_777';

  const server = createApp({
    auditService: {
      async extract() { throw new Error('Upstream failure'); },
    },
    logger: { error(...args) { logs.push(JSON.stringify(args)); }, debug() {} },
  }).listen(0, '127.0.0.1');
  await once(server, 'listening'); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const res = await fetch(`${base}/api/audit/extract?token=${queryTokenSentinel}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: `__Host-litgraph-zotero-session=${secretKeySentinel}`,
    },
    body: JSON.stringify({ file: { name: 'secret.pdf', base64: Buffer.from(manuscriptSentinel).toString('base64') } }),
  });

  assert.equal(res.status, 500);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const bodyText = await res.text();
  const combinedLogs = logs.join('\n');

  for (const leaked of [manuscriptSentinel, Buffer.from(manuscriptSentinel).toString('base64'), secretKeySentinel, queryTokenSentinel]) {
    assert.equal(bodyText.includes(leaked), false, `HTTP error response must not leak ${leaked}`);
    assert.equal(combinedLogs.includes(leaked), false, `Server logs must not leak ${leaked}`);
  }
});

// ============================================================================
// 6. Phase 1 & Phase 2 invariants: public demo isolation, gated search/paper APIs,
//    bounded TTLCache, bounded embeddings & stance batches (TOS 1, 2, 4A, 4C, 4D)
// ============================================================================

test('TOS 1, 2 & 4A: hosted /api/paper/* and /api/search/* fail closed (401 + no-store) before body parsing, and public demo stays static', async t => {
  const oldMode = process.env.APP_AUTH_MODE;
  process.env.APP_AUTH_MODE = 'zotero';
  t.after(() => { if (oldMode === undefined) delete process.env.APP_AUTH_MODE; else process.env.APP_AUTH_MODE = oldMode; });

  let upstreamCalls = 0;
  const unexpected = () => { upstreamCalls++; throw new Error('Must not reach upstream'); };
  const s2Client = {
    getPaper: unexpected, getCitations: unexpected, getReferences: unexpected,
    getPapersBatch: unexpected, searchPapers: unexpected, autocompletePapers: unexpected,
    searchSnippets: unexpected, getRecommendations: unexpected,
  };
  const typesafeClient = { configured: true, evaluate: unexpected };
  const oauth = { session: () => null, assertOrigin: () => { throw new Error('Must not reach'); } };

  const server = createApp({ s2Client, typesafeClient, zoteroOAuth: oauth, serveFrontend: false, logger: { error() {}, debug() {} } }).listen(0, '127.0.0.1');
  await once(server, 'listening'); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  // Even malformed JSON POSTs to /api/search/* must reject with 401 BEFORE JSON parsing!
  for (const [method, route, body] of [
    ['GET', '/api/paper/ARXIV:1706.03762', undefined],
    ['GET', '/api/paper/ARXIV:1706.03762/citations', undefined],
    ['GET', '/api/paper/ARXIV:1706.03762/references', undefined],
    ['GET', '/api/search/papers?query=transformers', undefined],
    ['GET', '/api/search/snippets?query=limitation', undefined],
    ['POST', '/api/search/embeddings', '{bad json'],
    ['POST', '/api/search/radio', '{bad json'],
    ['POST', '/api/search/stances', '{bad json'],
    ['POST', '/api/search/wander', '{bad json'],
    ['POST', '/api/search/discover', '{bad json'],
  ]) {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body,
    });
    assert.equal(res.status, 401, `${method} ${route} must fail closed with 401`);
    assert.equal(res.headers.get('cache-control'), 'no-store', `${method} ${route} must set Cache-Control: no-store`);
  }
  assert.equal(upstreamCalls, 0);

  // Hosted signed-out visitors stay in static demo mode; demo files contain no secret patterns.
  assert.equal(isDemoMode({ appLogin: true, connected: false }), true);
  assert.equal(isDemoMode(null), true);
  for (const entry of [...DEMO_PAPERS, ...DISCOVER_DEMOS]) {
    const raw = fs.readFileSync(path.join(ROOT, 'frontend', entry.snapshotPath.replace(/^\//, '')), 'utf8');
    assert.doesNotMatch(raw, /(x-api-key|Zotero-API-Key|TYPESAFE_API_KEY|S2_API_KEY|Bearer\s+[A-Za-z0-9._-]{16,})/i);
  }
});

test('TOS 4C & 4D: TTLCache enforces 128-entry cap, embeddings cap at 250 IDs, and stance batches stay <= 24 KB', async () => {
  const cache = new TTLCache({ ttlMs: 10 * 60 * 1000, maxEntries: 128 });
  for (let i = 0; i < 140; i++) cache.set(`k${i}`, i);
  assert.equal(cache.map.size, 128);
  assert.equal(cache.get('k0'), undefined, 'Oldest entry must be evicted at 128-entry cap');
  assert.equal(cache.get('k139'), 139);

  let requestedIds = 0;
  const mockS2 = {
    async getPapersBatch(ids) {
      requestedIds = ids.length;
      return ids.map(id => ({ paperId: id, embedding: { model: 'specter_v2', vector: [1, 0] } }));
    },
  };
  const manyIds = Array.from({ length: 400 }, (_, i) => `id-${i}`);
  await fetchCompactEmbeddings(mockS2, manyIds);
  assert.equal(requestedIds, 250, 'Embeddings fetch must cap at 250 IDs per batch');

  const hugeCandidates = Array.from({ length: 30 }, (_, i) => ({
    paperId: `p${i}`,
    title: `Paper ${i}`,
    contexts: ['x'.repeat(1000), 'y'.repeat(1000)],
  }));
  const batches = packStanceBatches({ title: 'Seed', abstract: 'a'.repeat(2000) }, hugeCandidates);
  assert.ok(batches.length >= 1);
  for (const batch of batches) {
    const bytes = Buffer.byteLength(JSON.stringify({ state: batch.state, questions: batch.questions }));
    assert.ok(bytes <= 24_000, `Stance batch must respect 24 KB TypeSafe budget, saw ${bytes}`);
  }
});
