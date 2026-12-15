# Ontology Routing Experiment Report

**Date:** 2026-12-15  
**Repository:** `lit-graph` (Groundwork)  
**Goal:** Evaluate competing zero-LLM query-to-ontology routing architectures for the private **Discover** workspace (`POST /api/search/discover`), mapping free-text research descriptors into five authoritative scholarly taxonomies before querying Semantic Scholar, arXiv, and PubMed.

---

## 1. Authoritative Ontologies & Experimental Protocol

All approaches operated over the identical official ontology snapshot bundled in [`lib/papers/ontologies.json`](../lib/papers/ontologies.json) (230 KB), pulled directly from authoritative endpoints before any statistical modeling:

| Ontology | Source | Nodes Indexed |
|---|---|---:|
| **Semantic Scholar** | `swagger.json` | 23 `fieldsOfStudy` + 13 `publicationTypes` |
| **arXiv** | `arxiv.org/category_taxonomy` | 155 categories with full official scope descriptions |
| **AEA JEL** | `aeaweb.org/econlit/classificationTree.xml` | 1,015 codes (20 L1, 139 L2, 856 L3) |
| **NBER** | `nber.org/programs-projects/programs-working-groups` | 32 (19 Programs + 13 Working Groups) |
| **PubMed / NLM MeSH** | `id.nlm.nih.gov/mesh/sparql` | 16 top-level categories + 113 L2 branches enriched with official NLM `scopeNote`, `entryTerms`, and L3 `childLabels` |

### Strict Leak-Free Split Protocol
To prevent overfitting and benchmark leakage, **both splits were frozen on `exp/ontology-base` (`dd56694`) prior to tuning any approach**:
- **Dev split (30 queries):** [`tests/fixtures/ontology-benchmark.json`](../tests/fixtures/ontology-benchmark.json) — used exclusively for iteration and threshold calibration.
- **Blind Held-Out Test split (50 queries):** [`tests/fixtures/ontology-benchmark-test.json`](../tests/fixtures/ontology-benchmark-test.json) — completely untouched until final head-to-head evaluation. Includes 10 economics, 10 CS, 10 biomedical, 10 physics/math/materials, 2 cross-disciplinary, and **8 adversarial polysemy traps** (*neural plasticity*, *crystal plasticity*, *phase equilibrium*, *propensity score matching*, *algorithmic fairness/auditing*, *publication bias*, *data-center congestion*, *epidemic graphs*).
- **Unified Evaluator:** [`experiments/ontology/eval.mjs`](../experiments/ontology/eval.mjs) (`--split=dev|test --json`).

---

## 2. Approaches Tested (Isolated Git Worktrees)

| Approach | Branch & Commit | Worktree | Architecture | Model Footprint |
|---|---|---|---|---|
| **Baseline** | `exp/ontology-base` (`dd56694`) | `/Users/amahajan/src/lit-graph` | Naive un-gated TF-IDF + static `BIOMED_CUES` keyword list | 0 MB |
| **#1 Hierarchical Lexical IR** | `exp/ontology-bm25-hierarchical` (`a3bdc92`) | `/Users/amahajan/src/lit-graph-wt-bm25` | Pure JS 2-stage router: corpus-derived information-theoretic domain-entropy classifier $H(D \mid t)$ + Okapi BM25 + IDF-weighted character 4-grams + JEL parent inheritance + official `econ.GN` fallback. Zero hardcoded subtopic keyword lists. | **0 MB** |
| **#2 Structured Dense Semantic** | `exp/ontology-dense-semantic` (`d4f436f`) | `/Users/amahajan/src/lit-graph-wt-dense` | Local `Xenova/bge-small-en-v1.5` (`fp32`, 33M params, 384-D) with dual-field `Int8`-quantized ontology vectors (`label` + `full`, 1.14 MB), per-ontology z-score standardization, and Stage-1 S2 macro-field + non-Section-C econ gating. | ~130 MB ONNX |
| **#3 Bitter Lesson (Purely Statistical)** | `exp/ontology-bitter-lesson` (`db60b58`) | `/Users/amahajan/src/lit-graph-wt-bitter` | **Zero domain heuristics**: no concept bridges, no MeSH blocklists, no JEL Section-C exclusions, no arXiv boosts, no manual S2 mapping. Raw official strings retrieved by `bge-small-en-v1.5` (top-31 candidates) and rescored by a 278M-param cross-encoder (`Xenova/bge-reranker-base`, `q8`) via a single dimensionless z-score + log-odds rule. | ~410 MB ONNX |

---

## 3. Results: Dev Split (30 Queries)

| Approach | Macro Score | Strict All-Pass | S2 Hit@3 | arXiv Hit@3 | JEL Hit@3 (Non-Econ FP) | NBER Hit@2 (Non-Econ FP) | MeSH Hit@2 | PubMed F1 (FPR) | Style / Year | Median Latency |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Baseline** (`dd56694`) | 79.9% | 46.7% (14/30) | 93.3% | 80.8% | 90.0% (1/20) | 87.5% (0/20) | 55.6% | 72.0% (33.3%) | 100% / 100% | **0.6 ms** |
| **#1 BM25** (`a3bdc92`) | 91.5% | **86.7% (26/30)** | **100.0%** | **96.2%** | **100.0% (0/20)** | **87.5% (0/20)** | **77.8%** | 87.5% (**0.0%**) | 100% / 100% | 1.9 ms |
| **#2 Dense** (`d4f436f`) | **91.9%** | 80.0% (24/30) | **100.0%** | **96.2%** | 90.0% (1/20) | **87.5%** (1/20) | **77.8%** | **100.0% (0.0%)** | 100% / 100% | 8.0 ms |
| **#3 Bitter** (`db60b58`) | 69.4% | 43.3% (13/30) | 90.0% | 69.2% | 70.0% (0/20) | 37.5% (0/20) | 55.6% | 94.1% (**0.0%**) | 100% / 100% | 1,496.6 ms |

---

## 4. Results: Blind Held-Out Test Split (50 Queries)

> **Key Scientific Finding:** Evaluating on the untouched 50-query test set exposed sharp generalization differences that `dev` alone hid.

| Approach | Macro Score | Dev→Test Gap | Strict All-Pass | S2 Hit@3 | arXiv Hit@3 | JEL Hit@3 (Non-Econ FP) | NBER Hit@2 (Non-Econ FP) | MeSH Hit@2 | PubMed F1 (FPR) | Style / Year | Median Latency |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Baseline** (`dd56694`) | 68.3% | -11.6 pts | 32.0% (16/50) | 84.0% | 48.8% | 83.3% (2/38) | 72.7% (0/38) | **58.3%** | 62.9% (31.6%) | 98% / 100% | **0.4 ms** |
| **#1 BM25** (`a3bdc92`) | 66.4% | -25.1 pts | **54.0% (27/50)** | 82.0% | 63.4% | 66.7% (2/38) | 72.7% (0/38) | 50.0% | 63.6% (7.9%) | 98% / 100% | **1.8 ms** |
| **#2 Dense** (`d4f436f`) | **70.0%** | -21.9 pts | 52.0% (26/50) | 88.0% | **65.9%** | 83.3% (**1/38**) | **90.9%** (1/38) | 33.3% | 58.8% (**0.0%**) | 98% / 100% | 9.3 ms |
| **#3 Bitter** (`db60b58`) | 68.2% | **-1.2 pts** | 42.0% (21/50) | **96.0%** | 56.1% | **100.0%** (3/38) | 45.5% (**0/38**) | 41.7% | **70.0%** (2.6%) | 98% / 100% | 1,457.8 ms |

### Held-Out Test Strict Pass by Domain Slice

| Test Slice | n | Baseline | #1 BM25 | #2 Dense | #3 Bitter |
|---|---:|---:|---:|---:|---:|
| `economics` | 10 | 1/10 (10%) | **4/10 (40%)** | 3/10 (30%) | 2/10 (20%) |
| `cs` | 10 | 5/10 (50%) | **7/10 (70%)** | **7/10 (70%)** | 4/10 (40%) |
| `biomed` | 10 | 4/10 (40%) | **5/10 (50%)** | 3/10 (30%) | 3/10 (30%) |
| `physics_math` | 10 | 3/10 (30%) | **7/10 (70%)** | **7/10 (70%)** | 6/10 (60%) |
| **`polysemy_trap`** | **8** | 2/8 (25%) | 3/8 (38%) | **6/8 (75%)** | 5/8 (63%) |
| `cross_disciplinary` | 2 | 1/2 (50%) | **1/2 (50%)** | 0/2 (0%) | **1/2 (50%)** |
| **Total Strict Pass** | **50** | 16/50 (32%) | **27/50 (54%)** | 26/50 (52%) | 21/50 (42%) |

### Adversarial Polysemy Traps Breakdown (Held-Out Test)

| Query | Baseline | #1 BM25 | #2 Dense | #3 Bitter |
|---|---|---|---|---|
| *"neural plasticity and synaptic pruning in adolescent brains"* | FAIL (`cs.NE`) | FAIL (`cs.NE`, PM FN) | **PASS** | **PASS** |
| *"crystal plasticity and fracture mechanics of titanium alloys"* | FAIL (`stat-mech`) | FAIL (`D25` Dental FP) | **PASS** | **PASS** |
| *"phase equilibrium thermodynamics of high-entropy alloys"* | **PASS** | **PASS** | **PASS** | **PASS** |
| *"propensity score matching estimators in econometrics"* | **PASS** | FAIL (JEL `C78`) | FAIL (JEL `C58`) | **PASS** |
| *"algorithmic fairness and bias auditing in automated hiring systems"* | FAIL (empty) | FAIL (JEL `M42` Audit FP) | **PASS** | FAIL (`stat.CO`) |
| *"publication bias and replication crisis in experimental psychology"* | FAIL (empty) | FAIL (empty) | FAIL (`q-bio`) | FAIL (`F02` PM FP) |
| *"queueing networks and congestion control protocols in data center routing"* | FAIL (`cs.SY`) | **PASS** | **PASS** | FAIL (`cs.SI`) |
| *"epidemic spreading and SIR contagion thresholds on temporal contact networks"* | FAIL (PM FP) | **PASS** | **PASS** | **PASS** |

---

## 5. Deep Analysis & Key Insights

1. **The Bitter Lesson Showed Up Directly in Generalization (`#3 Bitter`):**
   - With **zero** domain rules, **zero** concept bridges, and **zero** MeSH/JEL exclusions, `#3 Bitter` suffered virtually **no dev→test generalization drop (`-1.2 pts`)**, compared to `-25.1 pts` for `#1 BM25` and `-21.9 pts` for `#2 Dense`.
   - On blind held-out `test`, `#3 Bitter` beat every engineered method on **S2 Field Hit@3 (`96.0%`, 48/50)**, **JEL Hit@3 (`100.0%`, 12/12)**, and **PubMed Routing F1 (`70.0%`, 2.6% FPR)**, and passed 5/8 polysemy traps.
   - Its weakness was purely structural: `bge-reranker-base` (trained on MS-MARCO passage QA) systematically under-scores short 2-word NBER headers (`"Corporate Finance"`, `"Labor Studies"`) relative to 80-word arXiv/MeSH paragraphs (`NBER Hit@2 = 45.5%`), and running 31 cross-encoder pairs on CPU takes **1,458 ms/query** (~800x slower than BM25).

2. **Structured Dense Embeddings (`#2 Dense`) Dominated Polysemy & Semantic Bridges:**
   - Passing full natural-language sentences (never stopword-stripped bags of words!) to `bge-small-en-v1.5` with dual-field `label + full` Int8 embeddings yielded the **highest Macro Ontology Score on both `dev` (`91.9%`) and `test` (`70.0%`)**, **0.0% PubMed FPR (`0/38`)**, **90.9% NBER (`10/11`)**, **65.9% arXiv**, and **75% (6/8) on polysemy traps** at **9.3 ms/query**.
   - Its main blind-test weakness was overly tight biomed gating (`biomedGap >= -0.025`), causing 7/12 PubMed false negatives on specialist clinical queries (*atrial fibrillation ECG*, *CAR-T lymphoma*, *pediatric asthma*).

3. **Hierarchical Lexical IR (`#1 BM25`) Won Strict All-Pass Rate & Serverless Production Fitness:**
   - Achieved the **highest Strict All-Pass Rate on both `dev` (`86.7%`, 26/30) and held-out `test` (`54.0%`, 27/50 — +22 percentage points over Baseline)**, slashed test PubMed FPR **4x** (`31.6%` → `7.9%`), boosted test arXiv Hit@3 by **+14.6 pts** (`48.8%` → `63.4%`), and runs in **1.8 ms/query** with **0 MB external weights**.
   - Its fundamental ceiling is zero-lexical-overlap synonyms (`cancer` ↔ `Neoplasms`, `exoplanet` ↔ `extrasolar planets`, `bidder collusion` ↔ `auction theory`) and cross-domain polysemy (*titanium alloys* → *Biomedical and Dental Materials*; *bias auditing* → *Accounting Auditing*).

---

## 6. Production Decision & Next Steps

- **Merged to `main` for production (Vercel Serverless):** **Approach #1 (`exp/ontology-bm25-hierarchical`, `a3bdc92`)**. Groundwork deploys on Vercel Serverless Functions (250 MB unzipped bundle limit, read-only filesystem, zero-disk-write TOS invariant), making `@huggingface/transformers` + `onnxruntime-node` (~130–410 MB) unsuitable for direct bundling into `api/search/[action].js`. Approach #1 delivers `+22 pts` strict accuracy and a `4x` drop in PubMed false positives at `1.8 ms/query` with zero added runtime dependencies.
- **Preserved for future ML microservice / hybrid upgrade:** Both `exp/ontology-dense-semantic` (`d4f436f`) and `exp/ontology-bitter-lesson` (`db60b58`) remain intact on their dedicated branches. If Groundwork adds a lightweight external embedding endpoint (e.g., hosted `bge-small` / Cloud Run sidecar), a **Reciprocal Rank Fusion hybrid of #1 BM25 + #2 Dense** (combining BM25's exact clinical/technical token recall with Dense's 75% polysemy-trap precision and 90.9% NBER recall) is the highest-leverage next step.

---

## 7. Scaled Real-World Benchmark (423 Queries) & Automated CI

To tighten confidence intervals beyond the curated `30 dev / 50 test` benchmark (`±14%` CI on `n=50`), we added [`experiments/ontology/mine-benchmark.mjs`](../experiments/ontology/mine-benchmark.mjs) to harvest **343 real-world labeled papers** directly from authoritative APIs (**145 arXiv**, **92 PubMed MeSH**, **106 NBER Working Papers**), deterministically split `40/60` by `paperId` hash (zero paper/title overlap) and combined with the curated splits into:
- **`large-dev` (165 queries):** [`tests/fixtures/ontology-benchmark-large-dev.json`](../tests/fixtures/ontology-benchmark-large-dev.json) (30 curated + 135 mined)
- **`large-test` (258 queries):** [`tests/fixtures/ontology-benchmark-large-test.json`](../tests/fixtures/ontology-benchmark-large-test.json) (50 curated + 208 mined)

### Head-to-Head on Scaled Splits (`large-dev` & `large-test`, Wilson 95% CIs)

| Split | Approach | n | Macro | Strict Pass (95% CI) | S2@3 | arXiv@3 | JEL@3 (FP) | NBER@2 (FP) | MeSH@2 | PubMed F1 (FPR) | Latency |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `large-dev` | **#1 BM25 (`main`)** | 165 | **56.5%** | **40.6%** (33.4–48.2%) | 75.8% | 52.4% | **48.1%** (8/109) | 34.0% (**0/109**) | **50.0%** | **78.6%** (5.8%) | **1.96 ms** |
| `large-dev` | **#2 Dense (`bge-small`)** | 165 | 54.8% | 38.8% (31.7–46.4%) | **86.7%** | **60.7%** | 44.2% (**6/109**) | **44.0%** (6/109) | 29.5% | 63.8% (**2.5%**) | 8.12 ms |
| `large-test` | **#1 BM25 (`main`)** | 258 | 46.0% | 27.9% (22.8–33.7%) | 70.9% | 46.1% | 36.8% (17/177) | 28.0% (**4/177**) | **24.6%** | **69.3%** (7.4%) | **1.91 ms** |
| `large-test` | **#2 Dense (`bge-small`)** | 258 | **47.4%** | **32.9%** (27.5–38.9%) | **81.4%** | **50.8%** | **38.2%** (**7/177**) | **42.7%** (7/177) | 17.4% | 54.0% (**2.1%**) | 7.72 ms |

**Key takeaway from scaling `n = 50 → 258`:** On real paper titles, `#2 Dense` pulls clearly ahead on **S2 (+10.5 pts)**, **NBER (+14.7 pts)**, **arXiv (+4.7 pts)**, **JEL FP rate (2.4x lower)**, and **PubMed FPR (3.5x lower)**, while `#1 BM25` retains a **+15.3 pt PubMed F1** and **+7.2 pt MeSH** advantage on specialist clinical titles—confirming that a future **BM25 + Cloud Run Dense hybrid** is strongly complementary.

### Automated CI Workflow
[`.github/workflows/ontology-benchmark.yml`](../.github/workflows/ontology-benchmark.yml) automatically runs `npm test` and evaluates all four splits (`dev`, `test`, `large-dev`, `large-test`) on PRs/pushes touching `lib/papers/**`, `experiments/ontology/**`, or benchmark fixtures, enforces non-regression gates, publishes a Markdown scorecard to the GitHub Actions job summary, and archives JSON reports for 30 days.
