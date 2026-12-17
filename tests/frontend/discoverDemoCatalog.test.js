import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_DISCOVER_DEMO_KEY,
  DISCOVER_DEMOS,
  createDiscoverDemoClient,
  findDiscoverDemo,
} from "../../frontend/src/discover/discoverDemoCatalog.js";

const FRONTEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../frontend");

test("DISCOVER_DEMOS defines 3 preloaded Discover demos with stable lookup", () => {
  assert.equal(DISCOVER_DEMOS.length, 3);
  assert.deepEqual(
    DISCOVER_DEMOS.map((d) => d.key),
    ["game-theory-crowding", "ai-labor-productivity", "crispr-clinical-trials"],
  );
  assert.equal(DEFAULT_DISCOVER_DEMO_KEY, "game-theory-crowding");
  assert.equal(
    findDiscoverDemo("CRISPR gene editing clinical trials since 2022").key,
    "crispr-clinical-trials",
  );
  assert.equal(findDiscoverDemo("unknown-query").key, "game-theory-crowding");
});

test("all 3 static Discover demo snapshot files exist and contain valid ontology plans and results", () => {
  for (const entry of DISCOVER_DEMOS) {
    const filePath = path.join(FRONTEND_DIR, entry.snapshotPath.replace(/^\//, ""));
    assert.ok(fs.existsSync(filePath), `Missing Discover demo snapshot: ${filePath}`);

    const raw = fs.readFileSync(filePath, "utf8");
    assert.doesNotMatch(
      raw,
      /(x-api-key|Zotero-API-Key|TYPESAFE_API_KEY|S2_API_KEY|Bearer\s+[A-Za-z0-9._-]{16,})/i,
    );

    const snapshot = JSON.parse(raw);
    assert.equal(snapshot.plan?.original, entry.query);
    assert.ok(Array.isArray(snapshot.plan?.canonicalQueries) && snapshot.plan.canonicalQueries.length >= 1);
    assert.ok(Array.isArray(snapshot.results) && snapshot.results.length >= 5, `${entry.key}: expected >=5 results`);
    for (const paper of snapshot.results) {
      assert.ok(paper.paperId, `${entry.key}: missing paperId`);
      assert.ok(paper.title && paper.title.length > 5, `${entry.key}: missing title`);
      assert.ok(Array.isArray(paper.authors), `${entry.key}: expected authors array`);
      if (paper.url) {
        assert.match(paper.url, /^https?:\/\//i, `${entry.key}: invalid URL scheme`);
      }
    }
  }
});

test("createDiscoverDemoClient loads and caches static snapshots without hitting live APIs", async () => {
  const fetches = [];
  const client = createDiscoverDemoClient({
    fetchImpl: async (url) => {
      fetches.push(url);
      const filePath = path.join(FRONTEND_DIR, String(url).replace(/^\//, ""));
      const json = fs.readFileSync(filePath, "utf8");
      return new Response(json, { status: 200, headers: { "content-type": "application/json" } });
    },
  });

  const first = await client.loadDemo("ai-labor-productivity");
  const second = await client.loadDemo("recent empirical economics papers on generative ai labor productivity");
  assert.equal(first.entry.key, "ai-labor-productivity");
  assert.equal(second.entry.key, "ai-labor-productivity");
  assert.equal(first.snapshot.results.length, second.snapshot.results.length);
  assert.deepEqual(fetches, ["/demo/discover-ai-labor-productivity.json"]);
});
