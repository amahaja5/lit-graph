import test from "node:test";
import assert from "node:assert/strict";

import {
  extractZoteroIdentifier,
  generateZoteroShelves,
  pickDistantPair,
  selectAuthorBSides,
} from "../../lib/papers/zoteroWander.js";

test("extractZoteroIdentifier parses DOIs, arXiv IDs, and Groundwork-S2 markers while skipping attachments/notes", () => {
  assert.equal(
    extractZoteroIdentifier({ data: { itemType: "journalArticle", DOI: "https://doi.org/10.1038/s41586-021-03819-2" } }),
    "DOI:10.1038/s41586-021-03819-2",
  );
  assert.equal(
    extractZoteroIdentifier({ data: { itemType: "preprint", url: "https://arxiv.org/abs/1706.03762v7" } }),
    "ARXIV:1706.03762",
  );
  assert.equal(
    extractZoteroIdentifier({ data: { itemType: "journalArticle", extra: "Groundwork-S2: 204e3073870fae3d05bcbc2f6a8e263d9b72e776" } }),
    "204e3073870fae3d05bcbc2f6a8e263d9b72e776",
  );
  assert.equal(extractZoteroIdentifier({ data: { itemType: "attachment", title: "PDF" } }), null);
  assert.equal(extractZoteroIdentifier({ data: { itemType: "note", note: "Note" } }), null);
});

test("selectAuthorBSides skips top-cited flagship hits and excludes already-owned papers", () => {
  const authorPapers = [
    { paperId: "owned", title: "Owned Hit", citationCount: 50000, referenceCount: 40 },
    { paperId: "mega1", title: "Crime and Punishment (Top Hit 1)", citationCount: 20000, referenceCount: 45 },
    { paperId: "mega2", title: "Brothers Karamazov (Top Hit 2)", citationCount: 15000, referenceCount: 60 },
    { paperId: "bside1", title: "The Gambler (Short Gem)", citationCount: 42, referenceCount: 22, tldr: { text: "Concise insight." } },
    { paperId: "bside2", title: "White Nights", citationCount: 18, referenceCount: 19 },
    { paperId: "bside3", title: "The Double", citationCount: 85, referenceCount: 31 },
    { paperId: "bside4", title: "Notes from Dead House", citationCount: 60, referenceCount: 35 },
  ];

  const picked = selectAuthorBSides(authorPapers, {
    excludeIds: new Set(["owned"]),
    maxItems: 3,
    rng: () => 0.2,
  });

  assert.equal(picked.length, 3);
  assert.equal(picked.some((p) => p.paperId === "owned"), false);
  assert.equal(picked.some((p) => p.paperId === "mega1"), false);
  assert.equal(picked.some((p) => p.paperId === "mega2"), false);
  assert.ok(picked.some((p) => p.paperId === "bside1"));
});

test("pickDistantPair selects two Zotero items from distinct collections and fields", () => {
  const items = [
    { paperId: "p1", title: "ML 1", year: 2024, fieldsOfStudy: ["Computer Science"], collectionNames: ["ML"] },
    { paperId: "p2", title: "ML 2", year: 2024, fieldsOfStudy: ["Computer Science"], collectionNames: ["ML"] },
    { paperId: "p3", title: "Econ 1", year: 2016, fieldsOfStudy: ["Economics"], collectionNames: ["Macro"] },
  ];
  const pair = pickDistantPair(items, { rng: () => 0 });
  const ids = new Set(pair.map((p) => p.paperId));
  assert.equal(ids.has("p3"), true);
  assert.equal(ids.has("p1") || ids.has("p2"), true);
});

test("generateZoteroShelves builds Author B-Sides, Cross-Aisle, and Dusty Corner shelves without leaking keys or recommending owned items", async () => {
  const zoteroHeadersSeen = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    assert.equal(u.hostname, "api.zotero.org");
    zoteroHeadersSeen.push(init.headers);
    if (u.pathname.endsWith("/collections")) {
      return new Response(
        JSON.stringify([
          { key: "COL_ML", data: { name: "Transformers" } },
          { key: "COL_EC", data: { name: "Labor Econ" } },
        ]),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify([
        { key: "Z1", data: { itemType: "preprint", title: "Attention Is All You Need", url: "https://arxiv.org/abs/1706.03762", collections: ["COL_ML"], dateAdded: "2024-05-01T00:00:00Z" } },
        { key: "Z2", data: { itemType: "journalArticle", title: "Generative AI at Work", DOI: "10.3386/w31161", collections: ["COL_EC"], dateAdded: "2022-01-15T00:00:00Z" } },
      ]),
      { status: 200 },
    );
  };

  const s2Client = {
    async getPapersBatch(ids) {
      assert.equal(ids.length, 2);
      return [
        { paperId: "s2-ml", title: "Attention Is All You Need", year: 2017, citationCount: 100000, authors: [{ authorId: "a-vaswani", name: "Ashish Vaswani" }], s2FieldsOfStudy: [{ category: "Computer Science" }] },
        { paperId: "s2-ec", title: "Generative AI at Work", year: 2023, citationCount: 2200, authors: [{ authorId: "a-erik", name: "Erik Brynjolfsson" }], s2FieldsOfStudy: [{ category: "Economics" }] },
      ];
    },
    async getAuthorPapers() {
      return {
        data: [
          { paperId: "s2-ml", title: "Attention Is All You Need", citationCount: 100000, referenceCount: 40 },
          { paperId: "a-hit1", title: "Famous Followup", citationCount: 9000, referenceCount: 50 },
          { paperId: "a-bside1", title: "Overlooked Short Note", year: 2021, citationCount: 28, referenceCount: 18, tldr: { text: "A concise method." } },
          { paperId: "a-bside2", title: "Hidden Workshop Gem", year: 2022, citationCount: 14, referenceCount: 22 },
        ],
      };
    },
    async getRecommendations({ positivePaperIds }) {
      assert.equal(positivePaperIds.length, 2);
      return {
        recommendedPapers: [
          { paperId: "s2-ml", title: "Already Owned" },
          { paperId: "cross-1", title: "Transformer Models of Labor Market Skill Sorting", year: 2025, citationCount: 11, referenceCount: 34 },
        ],
      };
    },
    async getCitations(paperId, query) {
      assert.equal(paperId, "s2-ec");
      assert.equal(query.publicationDateOrYear, "2024:2026");
      return {
        data: [
          {
            isInfluential: true,
            intents: ["methodology"],
            citingPaper: { paperId: "dusty-1", title: "Field Experiment Re-evaluating AI Assistance", year: 2026, citationCount: 7, referenceCount: 29 },
          },
        ],
      };
    },
  };

  const result = await generateZoteroShelves({
    s2Client,
    session: { userId: "42", apiKey: "secret-zotero-key" },
    fetchImpl,
    nowYear: 2026,
    rng: () => 0.1,
  });

  assert.equal(result.resolvedCount, 2);
  assert.deepEqual(result.shelves.map((s) => s.id), ["author_bsides", "cross_aisle", "dusty_corner"]);
  assert.equal(JSON.stringify(result).includes("secret-zotero-key"), false);
  const allReturnedIds = result.shelves.flatMap((s) => s.items.map((i) => i.paperId));
  assert.equal(allReturnedIds.includes("s2-ml"), false);
  assert.equal(allReturnedIds.includes("s2-ec"), false);
  assert.ok(allReturnedIds.includes("cross-1"));
  assert.ok(allReturnedIds.includes("dusty-1"));
  assert.equal(zoteroHeadersSeen[0]["Zotero-API-Key"], "secret-zotero-key");
});
