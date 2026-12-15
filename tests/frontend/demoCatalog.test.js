import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_DEMO_KEY,
  DEMO_PAPERS,
  createDemoClient,
  findDemoPaper,
  getPrebakedExpansion,
  hasPrebakedExpansion,
  isDemoMode,
} from "../../frontend/src/graph/demoCatalog.js";
import {
  normalizeCitationBatch,
  normalizeReferenceBatch,
  toPaperNode,
} from "../../frontend/src/graph/normalize.js";

const FRONTEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../frontend");

test("DEMO_PAPERS defines 3 preloaded demos covering arXiv, NBER, and PMID", () => {
  assert.equal(DEMO_PAPERS.length, 3);
  assert.deepEqual(
    DEMO_PAPERS.map((p) => p.key),
    ["arxiv", "nber", "pmid"],
  );
  assert.deepEqual(
    DEMO_PAPERS.map((p) => p.badge),
    ["arXiv", "NBER", "PMID"],
  );
  assert.equal(DEFAULT_DEMO_KEY, "arxiv");
  assert.equal(findDemoPaper("NBER:w31161").key, "nber");
  assert.equal(findDemoPaper("unknown").key, "arxiv");
});

test("isDemoMode gates hosted signed-out visitors, defaults to unlocked locally, and supports ?demo=1 preview", () => {
  assert.equal(isDemoMode({ appLogin: true, connected: false }), true);
  assert.equal(isDemoMode({ appLogin: true, connected: true }), false);
  assert.equal(isDemoMode({ appLogin: false, connected: false }), false);
  assert.equal(isDemoMode({ appLogin: false, connected: false }, { search: "?demo=1" }), true);
  assert.equal(isDemoMode({ appLogin: true, connected: true }, { search: "?demo=true" }), true);
  assert.equal(isDemoMode(null), true);
});

test("all 3 static demo snapshot files exist, normalize cleanly, and include pre-baked 2nd-hop expansions", () => {
  for (const entry of DEMO_PAPERS) {
    const filePath = path.join(FRONTEND_DIR, entry.snapshotPath.replace(/^\//, ""));
    assert.ok(fs.existsSync(filePath), `Missing demo snapshot: ${filePath}`);

    const snapshot = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const rootNode = toPaperNode(snapshot.paper, { isRoot: true });
    assert.ok(rootNode?.paperId, `${entry.key}: missing seed paperId`);
    assert.ok(rootNode.abstract && rootNode.abstract.length > 40, `${entry.key}: expected seed abstract`);
    assert.ok(Number.isInteger(rootNode.year), `${entry.key}: expected seed year`);

    const citations = normalizeCitationBatch(rootNode.paperId, snapshot.citations);
    const references = normalizeReferenceBatch(rootNode.paperId, snapshot.references);
    assert.ok(citations.candidates.length >= 15, `${entry.key}: expected >=15 citations, got ${citations.candidates.length}`);
    assert.ok(references.candidates.length >= 15, `${entry.key}: expected >=15 references, got ${references.candidates.length}`);

    assert.equal(hasPrebakedExpansion(snapshot, rootNode.paperId), true);
    const secondHopIds = Object.keys(snapshot.expansions || {});
    assert.ok(secondHopIds.length >= 1, `${entry.key}: expected at least 1 pre-baked 2nd-hop expansion`);
    for (const id of secondHopIds) {
      assert.equal(hasPrebakedExpansion(snapshot, id), true);
      const sub = getPrebakedExpansion(snapshot, id);
      assert.ok(sub.citations.data.length + sub.references.data.length > 0, `${entry.key}: empty 2nd-hop expansion for ${id}`);
    }
    assert.equal(hasPrebakedExpansion(snapshot, "non-existent-paper"), false);
    assert.equal(getPrebakedExpansion(snapshot, "non-existent-paper"), null);
  }
});

test("createDemoClient loads and caches demo snapshots without hitting live APIs", async () => {
  const fetches = [];
  const client = createDemoClient({
    fetchImpl: async (url) => {
      fetches.push(url);
      const filePath = path.join(FRONTEND_DIR, String(url).replace(/^\//, ""));
      const json = fs.readFileSync(filePath, "utf8");
      return new Response(json, { status: 200, headers: { "content-type": "application/json" } });
    },
  });

  const first = await client.loadDemo("nber");
  const second = await client.loadDemo("NBER:w31161");
  assert.equal(first.entry.key, "nber");
  assert.equal(second.entry.key, "nber");
  assert.equal(first.snapshot.paper.paperId, second.snapshot.paper.paperId);
  assert.deepEqual(fetches, ["/demo/nber-w31161.json"]);
});
