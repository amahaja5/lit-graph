import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../../server/src/index.js';
import { handleCitationImport } from '../../lib/citation-import/citationImportHandler.js';
import auditHandler from '../../api/audit/[action].js';
import paperHandler from '../../api/paper/[paperId].js';
import paperCitationsHandler from '../../api/paper/[paperId]/citations.js';
import paperReferencesHandler from '../../api/paper/[paperId]/references.js';

test('hosted import, audit, and paper routes reject anonymous and legacy bearer access before processing', async t => {
  const oldMode=process.env.APP_AUTH_MODE, oldToken=process.env.AUDIT_ACCESS_TOKEN;
  process.env.APP_AUTH_MODE='zotero';process.env.AUDIT_ACCESS_TOKEN='legacy-token';
  t.after(()=>{ for(const [key,value] of [['APP_AUTH_MODE',oldMode],['AUDIT_ACCESS_TOKEN',oldToken]]) {if(value===undefined)delete process.env[key];else process.env[key]=value;} });
  let calls=0;
  const oauth={session:()=>null,assertOrigin:()=>{throw Error('Must not reach');}};
  const service={extract:()=>{calls++;return {};},status:()=>{calls++;return {};}};
  const s2Client={getPaper:()=>{calls++;return {};},getCitations:()=>{calls++;return {};},getReferences:()=>{calls++;return {};}};
  const server=createApp({zoteroOAuth:oauth,citationImport:service,auditService:service,s2Client,serveFrontend:false}).listen(0,'127.0.0.1');
  await once(server,'listening');t.after(()=>server.close());
  for(const path of ['import/status','audit/status','import/extract','audit/extract','paper/ARXIV:1706.03762','paper/ARXIV:1706.03762/citations','paper/ARXIV:1706.03762/references']){
    const isPost=path.endsWith('extract');
    const response=await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`,{method:isPost?'POST':'GET',headers:{Authorization:'Bearer legacy-token','Content-Type':'application/json'},body:isPost?'{}':undefined});
    assert.equal(response.status,401,`Expected 401 on /api/${path}`);
    assert.equal(response.headers.get('cache-control'),'no-store',`Expected no-store on /api/${path}`);
    assert.equal((await response.json()).error.code,'app_signin_required');
  }
  const response=()=>({code:200,headers:{},setHeader(k,v){this.headers[k.toLowerCase()]=v;},status(n){this.code=n;return this;},json(body){this.body=body;return this;}});
  const req={method:'POST',headers:{authorization:'Bearer legacy-token'},query:{action:'extract'},body:{}};
  const importRes=response();await handleCitationImport(req,importRes,'extract',{oauth,service});assert.equal(importRes.code,401);
  const auditRes=response();await auditHandler(req,auditRes);assert.equal(auditRes.code,401);
  const paperReq={method:'GET',headers:{authorization:'Bearer legacy-token'},query:{paperId:'ARXIV:1706.03762'}};
  for (const fn of [paperHandler, paperCitationsHandler, paperReferencesHandler]) {
    const res=response();
    await fn(paperReq,res);
    assert.equal(res.code,401);
    assert.equal(res.headers['cache-control'],'no-store');
    assert.equal(res.body.error.code,'app_signin_required');
  }
  assert.equal(calls,0);
});

test('hosted paper routes allow authenticated allowlisted Zotero sessions', async t => {
  const oldMode = process.env.APP_AUTH_MODE;
  process.env.APP_AUTH_MODE = 'zotero';
  t.after(() => { if (oldMode === undefined) delete process.env.APP_AUTH_MODE; else process.env.APP_AUTH_MODE = oldMode; });
  const oauth = { session: () => ({ userId: '42', username: 'researcher', apiKey: 'secret' }), assertOrigin: () => {} };
  const s2Client = {
    getPaper: async (id) => ({ paperId: id, title: 'Allowed Paper' }),
    getCitations: async () => ({ offset: 0, data: [] }),
    getReferences: async () => ({ offset: 0, data: [] }),
  };
  const server = createApp({ zoteroOAuth: oauth, s2Client, serveFrontend: false }).listen(0, '127.0.0.1');
  await once(server, 'listening'); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const route of ['/api/paper/test-id', '/api/paper/test-id/citations', '/api/paper/test-id/references']) {
    const res = await fetch(`${base}${route}`);
    assert.equal(res.status, 200, `Expected 200 on ${route}`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }
});
