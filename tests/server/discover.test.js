import test from "node:test";
import assert from "node:assert/strict";

import {
  ARXIV_ONTOLOGY,
  JEL_ONTOLOGY,
  MESH_ONTOLOGY,
  NBER_ONTOLOGY,
  S2_FIELDS_OF_STUDY,
  S2_PUBLICATION_TYPES,
  parseResearchDescriptor,
} from "../../lib/papers/ontologyParser.js";
import { parseArxivAtomFeed, runOntologyDiscovery } from "../../lib/papers/discoverService.js";

test("bundled authoritative ontologies include full arXiv, S2, NBER, JEL, and MeSH taxonomies", () => {
  assert.equal(S2_FIELDS_OF_STUDY.length, 23);
  assert.equal(S2_PUBLICATION_TYPES.length, 13);
  assert.equal(ARXIV_ONTOLOGY.length, 155);
  assert.equal(NBER_ONTOLOGY.length, 32);
  assert.ok(JEL_ONTOLOGY.length >= 1000, `Expected full JEL tree, got ${JEL_ONTOLOGY.length}`);
  assert.equal(MESH_ONTOLOGY.topLevel.length, 16);
  assert.ok(MESH_ONTOLOGY.branches.length >= 113, `Expected full MeSH level-2 tree, got ${MESH_ONTOLOGY.branches.length}`);
});

test("full ontologies accurately route diverse unseen research topics across CS, Astrophysics, Medicine, and Corporate Finance", () => {
  const crypto = parseResearchDescriptor("modern zero knowledge proofs and cryptography", { nowYear: 2026 });
  assert.ok(crypto.arxivCategories.some((c) => c.code === "cs.CR"), `Expected cs.CR, got ${JSON.stringify(crypto.arxivCategories)}`);
  assert.ok(crypto.s2Fields.includes("Computer Science"));

  // Note: lexical-gap queries like "exoplanet" vs official arXiv wording "extrasolar planets"
  // are tracked in tests/fixtures/ontology-benchmark.json; verify official arXiv wording here.
  const astro = parseResearchDescriptor("extrasolar planetary atmospheres and astrophysics since 2023", { nowYear: 2026 });
  assert.ok(astro.arxivCategories.some((c) => c.code === "astro-ph.EP"), `Expected astro-ph.EP, got ${JSON.stringify(astro.arxivCategories)}`);
  assert.ok(astro.s2Fields.includes("Physics"));

  const cardio = parseResearchDescriptor("cardiovascular diseases randomized clinical trials", { nowYear: 2026 });
  assert.equal(cardio.usePubmed, true);
  assert.ok(cardio.meshBranches.some((m) => m.code === "C14"), `Expected MeSH C14, got ${JSON.stringify(cardio.meshBranches)}`);

  const corpFin = parseResearchDescriptor("corporate finance bankruptcy liquidation papers", { nowYear: 2026 });
  assert.ok(corpFin.nberPrograms.some((n) => n.name === "Corporate Finance"), `Expected NBER Corporate Finance, got ${JSON.stringify(corpFin.nberPrograms)}`);
  assert.ok(corpFin.jelCodes.some((j) => j.code.startsWith("G3")), `Expected JEL G3*, got ${JSON.stringify(corpFin.jelCodes)}`);
});

test("parseResearchDescriptor maps 'modern theory papers on game theory and crowding' to closed ontologies and domain synonyms", () => {
  const plan = parseResearchDescriptor("what are good modern theory papers on game theory and crowding", { nowYear: 2026 });

  assert.equal(plan.style, "theory");
  assert.deepEqual(plan.yearRange, { minYear: 2020, maxYear: 2026 });
  assert.equal(plan.usePubmed, false);
  assert.ok(plan.s2Fields.includes("Economics"));
  assert.ok(plan.s2Fields.includes("Computer Science"));
  assert.ok(plan.arxivCategories.some((c) => c.code === "econ.TH"));
  assert.ok(plan.arxivCategories.some((c) => c.code === "cs.GT"));
  assert.ok(plan.jelCodes.some((j) => j.code.startsWith("C7")));
  assert.ok(plan.canonicalQueries.some((q) => /congestion games/i.test(q)));
  assert.ok(plan.canonicalQueries.some((q) => /crowding out/i.test(q)));
  assert.equal(/\bwhat\b|\bgood\b|\bpapers\b/i.test(plan.coreQuery), false);
});

test("parseResearchDescriptor activates PubMed/MeSH and explicit year spans for biomedical prompts", () => {
  const plan = parseResearchDescriptor("CRISPR gene editing clinical trials since 2022", { nowYear: 2026 });

  assert.equal(plan.usePubmed, true);
  assert.equal(plan.style, "empirical");
  assert.deepEqual(plan.yearRange, { minYear: 2022, maxYear: 2026 });
  assert.ok(plan.arxivCategories.some((c) => c.code === "q-bio.GN"));
});

test("parseArxivAtomFeed extracts canonical ARXIV:<id> records cleanly", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom">
    <entry>
      <id>http://arxiv.org/abs/2405.12345v2</id>
      <published>2024-05-19T12:00:00Z</published>
      <title>Equilibrium Congestion in Strategic Matching Markets</title>
      <summary>We characterize equilibrium properties of a theoretical congestion game.</summary>
      <author><name>Jane Doe</name></author>
      <category term="econ.TH" />
    </entry>
  </feed>`;
  const items = parseArxivAtomFeed(xml, "econ.TH");
  assert.equal(items.length, 1);
  assert.equal(items[0].paperId, "ARXIV:2405.12345");
  assert.equal(items[0].year, 2024);
  assert.equal(items[0].sourceBadge, "arXiv · econ.TH");
});

test("runOntologyDiscovery merges S2 + arXiv + PubMed, deduplicates, respects chip overrides, and prioritizes theory style", async () => {
  const s2Queries = [];
  const fetchedHosts = [];

  const s2Client = {
    async searchPapers(q, params) {
      s2Queries.push({ q, params });
      return {
        data: [
          {
            paperId: "p-emp",
            title: "Empirical Dataset Study of Crowding",
            year: 2024,
            abstract: "Using panel data and regression on an observational dataset.",
            citationCount: 25,
            s2FieldsOfStudy: [{ category: "Economics" }],
          },
          {
            paperId: "p-theory",
            title: "Equilibrium Characterization of Congestion Games with Crowding",
            year: 2024,
            abstract: "We prove a theorem characterizing equilibrium in a formal game-theoretic model.",
            citationCount: 15,
            s2FieldsOfStudy: [{ category: "Economics" }],
            externalIds: { ArXiv: "2405.12345" },
          },
        ],
      };
    },
  };

  const fetchImpl = async (url) => {
    const u = new URL(String(url));
    fetchedHosts.push(u.hostname);
    if (u.hostname === "export.arxiv.org") {
      return new Response(
        `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">
          <entry>
            <id>http://arxiv.org/abs/2405.12345v1</id>
            <published>2024-05-19T00:00:00Z</published>
            <title>Equilibrium Characterization of Congestion Games with Crowding</title>
            <summary>Duplicate of S2 item should dedupe.</summary>
            <author><name>A. Author</name></author>
            <category term="econ.TH" />
          </entry>
          <entry>
            <id>http://arxiv.org/abs/2501.99999v1</id>
            <published>2025-01-10T00:00:00Z</published>
            <title>Axiomatic Mechanism Design Under Strategic Crowding</title>
            <summary>A theoretical proposition on congestion games and crowding incentives.</summary>
            <author><name>B. Author</name></author>
            <category term="cs.GT" />
          </entry>
        </feed>`,
        { status: 200 },
      );
    }
    throw new Error(`Unexpected host: ${u.hostname}`);
  };

  const out = await runOntologyDiscovery({
    query: "what are good modern theory papers on game theory and crowding",
    s2Client,
    fetchImpl,
    nowYear: 2026,
  });

  assert.ok(s2Queries.length >= 1);
  assert.ok(s2Queries[0].params.fieldsOfStudy.includes("Economics"));
  assert.equal(s2Queries[0].params.year, "2020-2026");
  assert.deepEqual(fetchedHosts, ["export.arxiv.org"]);
  // Deduplicated arXiv:2405.12345 -> 3 unique papers total
  assert.equal(out.results.length, 3);
  // Theory papers rank above empirical panel-data paper
  assert.notEqual(out.results[0].paperId, "p-emp");

  // Overrides can turn off arXiv categories & yearRange cleanly
  fetchedHosts.length = 0;
  const overridden = await runOntologyDiscovery({
    query: "what are good modern theory papers on game theory and crowding",
    overrides: { arxivCategories: [], yearRange: null },
    s2Client,
    fetchImpl,
    nowYear: 2026,
  });
  assert.deepEqual(fetchedHosts, []);
  assert.equal(overridden.plan.yearRange, null);
  assert.deepEqual(overridden.plan.arxivCategories, []);
});
