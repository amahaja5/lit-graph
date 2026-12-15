import test from "node:test";
import assert from "node:assert/strict";

import { encodeUnitVectorInt8 } from "../../lib/papers/embeddings.js";
import {
  FOCUS_CRITIQUES,
  FOCUS_METHODOLOGY,
  VIBE_MODE_BALANCED,
  VIBE_MODE_BRIDGES,
  VIBE_MODE_CLOSE,
  buildRocchioVibeVector,
  computeCitationSpecificity,
  cosineSimilarity,
  decodeUnitVector,
  detectCritiqueScore,
  isExplicitPaperIdentifier,
  isLikelySurvey,
  selectDynamicCandidates,
} from "../../frontend/src/graph/vibeRank.js";

function makeUnitVec(dims, hotIndices) {
  const arr = new Array(dims).fill(0);
  for (const [idx, val] of Object.entries(hotIndices)) arr[Number(idx)] = val;
  const b64 = encodeUnitVectorInt8(arr);
  return decodeUnitVector(b64);
}

test("isExplicitPaperIdentifier distinguishes explicit paper IDs from natural-language topic queries", () => {
  for (const id of [
    "ARXIV:1706.03762",
    "DOI:10.1038/s41586-021-03819-2",
    "10.1038/s41586-021-03819-2",
    "PMID:34265844",
    "NBER:w31161",
    "204e3073870fae3d05bcbc2f6a8e263d9b72e776",
    "https://arxiv.org/abs/1706.03762",
    "https://www.nber.org/papers/w31161",
  ]) {
    assert.equal(isExplicitPaperIdentifier(id), true, `Expected identifier: ${id}`);
  }
  for (const query of [
    "attention mechanisms for protein folding",
    "generative ai productivity call center",
    "sparse autoencoders mechanistic interpretability",
    "Attention Is All You Need",
  ]) {
    assert.equal(isExplicitPaperIdentifier(query), false, `Expected topic query: ${query}`);
  }
});

test("Int8 unit-vector quantization preserves cosine similarity within 0.005 on 768-D vectors", () => {
  const dims = 768;
  const rawA = Array.from({ length: dims }, (_, i) => Math.sin(i * 0.13) + Math.cos(i * 0.07));
  const rawB = Array.from({ length: dims }, (_, i) => Math.sin(i * 0.13 + 0.4) + 0.5 * Math.cos(i * 0.11));

  const exactCos = cosineSimilarity(Float32Array.from(rawA), Float32Array.from(rawB));
  const decA = decodeUnitVector(encodeUnitVectorInt8(rawA));
  const decB = decodeUnitVector(encodeUnitVectorInt8(rawB));
  const approxCos = cosineSimilarity(decA, decB);

  assert.ok(Math.abs(exactCos - approxCos) < 0.005, `Expected <0.005 error, got ${Math.abs(exactCos - approxCos)}`);
});

test("buildRocchioVibeVector steers similarity toward Review Cart positives and away from dismissed negatives", () => {
  const seed = makeUnitVec(8, { 0: 1, 1: 0.2 });
  const posCart = makeUnitVec(8, { 0: 0.5, 2: 1 });
  const negDismiss = makeUnitVec(8, { 0: 0.5, 3: 1 });

  const steered = buildRocchioVibeVector({
    seedVector: seed,
    positiveVectors: [posCart],
    negativeVectors: [negDismiss],
  });

  const candNearPos = makeUnitVec(8, { 0: 0.4, 2: 0.9 });
  const candNearNeg = makeUnitVec(8, { 0: 0.4, 3: 0.9 });
  assert.ok(cosineSimilarity(steered, candNearPos) > cosineSimilarity(steered, candNearNeg));
});

test("citation specificity rewards focused high-engagement papers over famous mega-surveys", () => {
  const focused = {
    isInfluential: true,
    intents: ["methodology"],
    contexts: ["We replace their estimator...", "Following their algorithm...", "Unlike their baseline..."],
    targetPaper: { paperId: "focused", title: "Targeted Method Fix", referenceCount: 22, citationCount: 6 },
  };
  const survey = {
    isInfluential: false,
    intents: ["background"],
    contexts: ["See also Smith et al."],
    targetPaper: { paperId: "survey", title: "A Comprehensive Survey of Everything", referenceCount: 380, citationCount: 45000, publicationTypes: ["Review"] },
  };

  assert.equal(isLikelySurvey(survey.targetPaper), true);
  assert.equal(isLikelySurvey(focused.targetPaper), false);
  assert.ok(computeCitationSpecificity(focused) > computeCitationSpecificity(survey) + 0.3);
});

test("selectDynamicCandidates ranks high-vibe niche papers above low-vibe mega-cited papers and respects MMR + era quotas", () => {
  const seedPaper = { paperId: "seed", title: "Causal Forest Estimator", year: 2018, fieldsOfStudy: ["Economics"] };
  const vectors = new Map([
    ["seed", makeUnitVec(8, { 0: 1 })],
    ["twin-recent", makeUnitVec(8, { 0: 0.96, 1: 0.25 })],
    ["twin-clone", makeUnitVec(8, { 0: 0.96, 1: 0.24 })],
    ["distinct-mid", makeUnitVec(8, { 0: 0.88, 2: 0.45 })],
    ["distinct-early", makeUnitVec(8, { 0: 0.85, 3: 0.50 })],
    ["famous-survey", makeUnitVec(8, { 0: 0.48, 4: 0.88 })],
    ["bio-bridge", makeUnitVec(8, { 0: 0.72, 5: 0.68 })],
    ["rebuttal", makeUnitVec(8, { 0: 0.80, 6: 0.55 })],
  ]);

  const candidates = [
    {
      relation: "citation",
      isInfluential: true,
      intents: ["methodology"],
      contexts: ["We adapt the causal forest estimator...", "We modify their splitting rule..."],
      targetPaper: { paperId: "twin-recent", title: "Double-Debiased Causal Forests", year: 2025, citationCount: 5, referenceCount: 24, fieldsOfStudy: ["Economics"] },
    },
    {
      relation: "citation",
      isInfluential: false,
      intents: ["background"],
      contexts: ["As noted in prior work."],
      targetPaper: { paperId: "famous-survey", title: "A Survey of Machine Learning", year: 2021, citationCount: 50000, referenceCount: 410, publicationTypes: ["Review"], fieldsOfStudy: ["Computer Science"] },
    },
    {
      relation: "citation",
      isInfluential: true,
      intents: ["result"],
      contexts: ["However, their variance estimator fails to hold under cluster dependence."],
      targetPaper: { paperId: "rebuttal", title: "Comment on Causal Forest Variance Estimates", year: 2022, citationCount: 18, referenceCount: 19, publicationTypes: ["LettersAndComments"], fieldsOfStudy: ["Economics"] },
    },
    {
      relation: "citation",
      isInfluential: false,
      intents: ["methodology"],
      contexts: ["Applying causal forests to genomic response..."],
      targetPaper: { paperId: "bio-bridge", title: "Heterogeneous Drug Effects via Trees", year: 2024, citationCount: 12, referenceCount: 30, fieldsOfStudy: ["Biology"] },
    },
    {
      relation: "citation",
      isInfluential: false,
      intents: ["methodology"],
      contexts: ["Using the estimator."],
      targetPaper: { paperId: "distinct-early", title: "Early Policy Trees", year: 2019, citationCount: 40, referenceCount: 28, fieldsOfStudy: ["Economics"] },
    },
    {
      relation: "citation",
      isInfluential: false,
      intents: ["methodology"],
      contexts: ["Using the estimator."],
      targetPaper: { paperId: "distinct-mid", title: "Panel Causal Forests", year: 2022, citationCount: 35, referenceCount: 25, fieldsOfStudy: ["Economics"] },
    },
  ];

  // Close Cousins: niche 5-citation twin beats 50,000-citation unrelated survey!
  const close = selectDynamicCandidates(candidates, 3, {
    seedPaper,
    vibeVector: vectors.get("seed"),
    vectors,
    vibeMode: VIBE_MODE_CLOSE,
    nowYear: 2026,
  });
  assert.equal(close[0].targetPaper.paperId, "twin-recent");
  assert.ok(!close.some((c) => c.targetPaper.paperId === "famous-survey"));
  assert.ok(close[0].vibeMeta.reasons.some((r) => /vibe match/.test(r)));

  // Hide surveys removes famous-survey completely
  const noSurveys = selectDynamicCandidates(candidates, 10, {
    seedPaper,
    vibeVector: vectors.get("seed"),
    vectors,
    hideSurveys: true,
    nowYear: 2026,
  });
  assert.equal(noSurveys.some((c) => c.targetPaper.paperId === "famous-survey"), false);

  // Critiques focus boosts the rebuttal/comment paper to #1
  const critiques = selectDynamicCandidates(candidates, 3, {
    seedPaper,
    vibeVector: vectors.get("seed"),
    vectors,
    vibeMode: VIBE_MODE_BALANCED,
    focus: FOCUS_CRITIQUES,
    nowYear: 2026,
  });
  assert.equal(critiques[0].targetPaper.paperId, "rebuttal");
  assert.ok(detectCritiqueScore(candidates[2]) >= 0.6);

  // Far Bridges boosts cross-field biology bridge paper
  const bridges = selectDynamicCandidates(candidates, 3, {
    seedPaper,
    vibeVector: vectors.get("seed"),
    vectors,
    vibeMode: VIBE_MODE_BRIDGES,
    hideSurveys: true,
    nowYear: 2026,
  });
  assert.equal(bridges[0].targetPaper.paperId, "bio-bridge");
  assert.ok(bridges[0].vibeMeta.reasons.some((r) => /Cross-field: Biology/.test(r)));

  // Methodology focus keeps methodology builders on top
  const method = selectDynamicCandidates(candidates, 2, {
    seedPaper,
    vibeVector: vectors.get("seed"),
    vectors,
    focus: FOCUS_METHODOLOGY,
    nowYear: 2026,
  });
  assert.equal(method[0].targetPaper.paperId, "twin-recent");
});
