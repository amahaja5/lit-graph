import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";

import { createApp } from "../../server/src/index.js";
import { createSearchHandler } from "../../lib/papers/searchHandler.js";
import vercelSearch from "../../api/search/[action].js";

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test("hosted /api/search/* routes reject anonymous requests with 401 and Cache-Control: no-store before calling S2 or TypeSafe", async (t) => {
  const oldMode = process.env.APP_AUTH_MODE;
  process.env.APP_AUTH_MODE = "zotero";
  t.after(() => {
    if (oldMode === undefined) delete process.env.APP_AUTH_MODE;
    else process.env.APP_AUTH_MODE = oldMode;
  });

  let upstreamCalls = 0;
  const fail = () => { upstreamCalls += 1; throw new Error("Must not reach upstream"); };
  const s2Client = {
    searchPapers: fail,
    autocompletePapers: fail,
    searchSnippets: fail,
    getPapersBatch: fail,
    getRecommendations: fail,
  };
  const typesafeClient = { configured: true, evaluate: fail };
  const oauth = { session: () => null, assertOrigin: () => { throw new Error("Must not reach"); } };

  const server = createApp({ s2Client, typesafeClient, zoteroOAuth: oauth, serveFrontend: false, logger: { error() {}, debug() {} } }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  for (const [method, path, body] of [
    ["GET", "/api/search/papers?query=transformers", undefined],
    ["GET", "/api/search/autocomplete?query=atten", undefined],
    ["GET", "/api/search/snippets?query=attention+limitation", undefined],
    ["POST", "/api/search/embeddings", JSON.stringify({ paperIds: ["p1"] })],
    ["POST", "/api/search/radio", JSON.stringify({ positivePaperIds: ["p1"] })],
    ["POST", "/api/search/stances", JSON.stringify({ seedTitle: "A", candidates: [{ paperId: "p1", contexts: ["x"] }] })],
  ]) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body,
    });
    assert.equal(res.status, 401, `Expected 401 on ${method} ${path}`);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal((await res.json()).error.code, "app_signin_required");
  }

  // Vercel adapter also fails closed with 401 + no-store
  const vRes = mockRes();
  await vercelSearch({ method: "GET", headers: {}, query: { action: "papers", query: "transformers" } }, vRes);
  assert.equal(vRes.statusCode, 401);
  assert.equal(vRes.headers["cache-control"], "no-store");
  assert.equal(upstreamCalls, 0);
});

test("authenticated /api/search/* endpoints validate inputs, return compact Int8 embeddings, and forward Paper Radio & snippets", async (t) => {
  const oldMode = process.env.APP_AUTH_MODE;
  process.env.APP_AUTH_MODE = "zotero";
  t.after(() => {
    if (oldMode === undefined) delete process.env.APP_AUTH_MODE;
    else process.env.APP_AUTH_MODE = oldMode;
  });

  const recorded = [];
  const s2Client = {
    async searchPapers(query, params) {
      recorded.push({ fn: "searchPapers", query, params });
      return { total: 1, data: [{ paperId: "p1", title: "Matched Paper" }] };
    },
    async autocompletePapers(query) {
      recorded.push({ fn: "autocompletePapers", query });
      return { matches: [{ id: "p1", title: "Matched Paper" }] };
    },
    async searchSnippets(query, params) {
      recorded.push({ fn: "searchSnippets", query, params });
      return { data: [{ snippet: { text: "However, their method fails on long sequences." }, paper: { corpusId: 123, title: "Critique Paper" } }] };
    },
    async getPapersBatch(ids, params) {
      recorded.push({ fn: "getPapersBatch", ids, params });
      return [
        { paperId: "p1", embedding: { model: "specter_v2", vector: [1, 0, 0, 0] } },
        { paperId: "p2", embedding: null },
      ];
    },
    async getRecommendations(payload, params) {
      recorded.push({ fn: "getRecommendations", payload, params });
      return { recommendedPapers: [{ paperId: "cousin-1", title: "Unlinked Cousin" }] };
    },
  };
  const typesafeClient = {
    configured: true,
    model: "jev-1.13.0",
    async evaluate({ questions }) {
      const answers = Object.fromEntries(
        Object.keys(questions).map((k) => [
          k,
          { type: "choice", choice: "challenges_or_rebuts", confidence: 0.91, probabilities: { challenges_or_rebuts: 0.91, modifies_method: 0.03, replicates_or_audits: 0.02, extends_domain: 0.02, background_mention: 0.02 } },
        ]),
      );
      return { model: "jev-1.13.0", answers };
    },
  };
  const oauth = { session: () => ({ userId: "42", username: "researcher", apiKey: "k" }), assertOrigin: () => {} };

  const server = createApp({ s2Client, typesafeClient, zoteroOAuth: oauth, serveFrontend: false, logger: { error() {}, debug() {} } }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  // 1. Paper search
  const papersRes = await fetch(`${base}/api/search/papers?query=causal+forests&limit=5`);
  assert.equal(papersRes.status, 200);
  assert.equal(papersRes.headers.get("cache-control"), "no-store");
  assert.equal((await papersRes.json()).data[0].paperId, "p1");

  // 2. Embeddings batch -> Int8 base64 vectors
  const embRes = await fetch(`${base}/api/search/embeddings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paperIds: ["p1", "p2"] }),
  });
  assert.equal(embRes.status, 200);
  const embBody = await embRes.json();
  assert.equal(embBody.count, 1);
  assert.equal(embBody.missingCount, 1);
  assert.equal(embBody.dims, 4);
  assert.ok(typeof embBody.vectors.p1 === "string" && embBody.vectors.p1.length > 0);

  // 3. Paper Radio
  const radioRes = await fetch(`${base}/api/search/radio`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ positivePaperIds: ["p1", "p2"], negativePaperIds: ["p3"], limit: 10 }),
  });
  assert.equal(radioRes.status, 200);
  assert.equal((await radioRes.json()).recommendedPapers[0].paperId, "cousin-1");

  // 4. Snippets
  const snipRes = await fetch(`${base}/api/search/snippets?query=attention+limitation`);
  assert.equal(snipRes.status, 200);
  assert.equal((await snipRes.json()).data.length, 1);

  // 5. Stances via TypeSafe
  const stanceRes = await fetch(`${base}/api/search/stances`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      seedTitle: "Attention Is All You Need",
      candidates: [{ paperId: "c1", title: "Critique", contexts: ["However, quadratic attention fails to scale."] }],
    }),
  });
  assert.equal(stanceRes.status, 200);
  const stanceBody = await stanceRes.json();
  assert.equal(stanceBody.configured, true);
  assert.equal(stanceBody.stances.c1.stance, "challenges_or_rebuts");

  // 6. Validation errors return 400 before upstream calls
  const badRes = await fetch(`${base}/api/search/papers?query=test&unknown=1`);
  assert.equal(badRes.status, 400);
  const badRadio = await fetch(`${base}/api/search/radio`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ positivePaperIds: [] }),
  });
  assert.equal(badRadio.status, 400);

  // 7. Wrong verb returns 405
  const handler = createSearchHandler({ client: s2Client, typesafeClient, oauth, env: { APP_AUTH_MODE: "zotero" } });
  const wrongVerbRes = mockRes();
  await handler({ method: "POST", headers: {}, query: { query: "abc" } }, wrongVerbRes, "papers", { query: "abc" });
  assert.equal(wrongVerbRes.statusCode, 405);
});
