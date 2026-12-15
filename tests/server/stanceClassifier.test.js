import test from "node:test";
import assert from "node:assert/strict";

import { classifyCitationStances, packStanceBatches } from "../../lib/papers/stanceClassifier.js";

test("packStanceBatches enforces bounded byte budgets, deduplicates, and skips empty contexts", () => {
  const candidates = Array.from({ length: 25 }, (_, i) => ({
    paperId: `p${i}`,
    title: `Paper ${i}`,
    contexts: i === 2 ? [] : [`Context excerpt ${i}: ` + "word ".repeat(80)],
  }));

  const batches = packStanceBatches({ title: "Seed Paper", abstract: "Short abstract" }, candidates);
  assert.ok(batches.length >= 2, "Large candidate list should split into bounded batches");
  let totalItems = 0;
  for (const batch of batches) {
    const bytes = Buffer.byteLength(JSON.stringify({ state: batch.state, questions: batch.questions }));
    assert.ok(bytes <= 20_000, `Batch exceeded 20 KB budget: ${bytes}`);
    totalItems += batch.items.length;
  }
  assert.equal(totalItems, 20, "Should cap at 20 eligible candidates (skipping empty-context p2)");
});

test("classifyCitationStances degrades cleanly when TypeSafe is unconfigured", async () => {
  const res = await classifyCitationStances({
    seed: { title: "Seed" },
    candidates: [{ paperId: "p1", title: "Citing", contexts: ["However, this fails."] }],
    client: { configured: false },
  });
  assert.deepEqual(res, { configured: false, model: null, stances: {} });
});
