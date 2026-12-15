# Changelog

All notable changes to Groundwork (`lit-graph`) are documented in this file.

## [Unreleased] / 2026-12-15

### Added
- **Private `Discover` Workspace (`#discover`):** Added an allowlisted-only, ontology-guided literature discovery workspace hidden from signed-out public visitors while keeping `#explore` a focused citation graph + Review Cart workspace (`frontend/src/discover/discover.js`, `lib/papers/discoverService.js`, `POST /api/search/discover`).
- **Full Official Scholarly Ontologies (`lib/papers/ontologies.json`):** Bundled complete official taxonomies pulled from authoritative sources:
  - Semantic Scholar: 23 `fieldsOfStudy` + 13 `publicationTypes`
  - arXiv: all 155 official categories with full scope descriptions
  - AEA JEL: all 1,015 official classification codes (L1–L3)
  - NBER: all 32 official Programs (19) and Working Groups (13)
  - PubMed / NLM MeSH: 16 top-level categories + 113 Level-2 branches enriched via official NLM SPARQL (`scopeNote`, `entryTerms`, L3 `childLabels`)
- **2-Stage Entropy-Gated Hierarchical BM25 Ontology Router (`lib/papers/ontologyParser.js`):** Replaced naive TF-IDF + static biomedical keyword cues with a corpus-derived information-theoretic domain-entropy classifier $H(D \mid t)$, Okapi BM25, IDF-weighted character 4-grams, JEL parent-hierarchy inheritance, and official `econ.GN` fallback (`1.8 ms/query`, zero external ML dependencies, Vercel Serverless & TOS-compliant).
- **Frozen 80-Query + Scaled 423-Query Ontology Routing Benchmarks & Automated CI:**
  - Added 30-query `dev` split (`tests/fixtures/ontology-benchmark.json`), 50-query blind held-out `test` split including 8 adversarial polysemy traps (`tests/fixtures/ontology-benchmark-test.json`), and a reproducible real-world ground-truth miner (`experiments/ontology/mine-benchmark.mjs`) generating `large-dev` (165 queries) and `large-test` (258 queries) from arXiv, PubMed MeSH, and NBER APIs (`tests/fixtures/ontology-benchmark-large-*.json`).
  - Upgraded `experiments/ontology/eval.mjs` with Wilson 95% confidence intervals, per-source breakdowns, `--markdown` scorecards, and CI regression gates (`--min-macro`, `--min-strict`, `--max-pubmed-fpr`).
  - Added GitHub Actions workflow `.github/workflows/ontology-benchmark.yml` to run `npm test` + all 4 benchmark splits automatically on PRs/pushes to `main`.
  - Documented the 4-way experiment comparing Baseline TF-IDF, #1 Hierarchical BM25 (`exp/ontology-bm25-hierarchical`), #2 Structured Dense `bge-small-en-v1.5` (`exp/ontology-dense-semantic`), and #3 Pure Bitter Lesson `bge-small` + `bge-reranker-base` (`exp/ontology-bitter-lesson`) across both curated and scaled splits in `docs/ontology-routing-experiment-report.md`.
- **Opt-In Zotero Shelf Discovery (`eb90a84`):** Added `POST /api/search/wander` (`lib/papers/zoteroWander.js`) for opt-in serendipitous browsing across a user's Zotero library (*Author B-Sides*, *Cross-Aisle Endcaps*, *Dusty Corners*).

### Changed
- **Citation Graph Visual Overhaul & TOS Hardening (`c0dfac8`):** Upgraded `graphRenderer.js` with curved cubic Bézier edges, center-out vertical column distribution, 2D bounding-box label collision suppression, floating hover callouts, and Zotero-aligned palette; tightened `TTLCache` caps (128 entries), auth-before-JSON middleware ordering, URL scheme guards, and input bounds.
- **Phase 2 Allowlisted Discovery (`5e08fde`):** Added SPECTER2 `Int8` quantized embeddings (`lib/papers/embeddings.js`), dynamic `vibeRank.js` (Rocchio steering, citation specificity, embedding-space MMR, era quotas), 500-candidate in-memory pools, Paper Radio (`/recommendations/v1/papers/`), `/api/search/:action`, and optional TypeSafe citation-stance analysis.
- **Public Demo Gating (`f5f7879`):** Gated `/api/paper/*` behind `requireAppAccess` (`Cache-Control: no-store`) and preloaded 3 static public demos (arXiv, NBER, PMID) for signed-out hosted visitors.
