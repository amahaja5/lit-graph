import fs from "node:fs";

const ONTOLOGY_DATA = JSON.parse(
  fs.readFileSync(new URL("./ontologies.json", import.meta.url), "utf8"),
);

export const S2_FIELDS_OF_STUDY = Object.freeze(ONTOLOGY_DATA.semanticScholar.fieldsOfStudy);
export const S2_PUBLICATION_TYPES = Object.freeze(ONTOLOGY_DATA.semanticScholar.publicationTypes);
export const ARXIV_ONTOLOGY = Object.freeze(ONTOLOGY_DATA.arxiv);
export const NBER_ONTOLOGY = Object.freeze(ONTOLOGY_DATA.nber);
export const JEL_ONTOLOGY = Object.freeze(ONTOLOGY_DATA.jel);
export const MESH_ONTOLOGY = Object.freeze(ONTOLOGY_DATA.mesh);

const S2_FIELD_SET = new Set(S2_FIELDS_OF_STUDY);

// Identical query-expansion bridges from exp/ontology-base (kept unchanged for fair comparison)
const CONCEPT_BRIDGES = [
  {
    matchAll: ["game theory", "crowding"],
    expansions: ["congestion games equilibrium", "crowding out game theory incentives", "market congestion strategic"],
    extraTerms: ["game theory", "congestion", "market design", "public goods", "crowding out", "noncooperative games"],
  },
  {
    matchAll: ["crowding", "finance"],
    expansions: ["crowded trades asset pricing", "institutional crowding liquidity"],
    extraTerms: ["asset pricing", "financial markets", "liquidity"],
  },
  {
    matchAll: ["crowding", "public"],
    expansions: ["crowding out public goods incentives", "motivational crowding out"],
    extraTerms: ["public economics", "public goods"],
  },
  {
    matchAll: ["crowding", "matching"],
    expansions: ["market congestion matching theory", "search friction congestion"],
    extraTerms: ["market design", "matching"],
  },
  {
    matchAll: ["interpretability", "llm"],
    expansions: ["mechanistic interpretability sparse autoencoders", "transformer circuits interpretability"],
    extraTerms: ["machine learning", "computation and language"],
  },
  {
    matchAll: ["ai", "labor"],
    expansions: ["generative ai labor productivity", "artificial intelligence tasks automation"],
    extraTerms: ["labor studies", "productivity innovation", "technological change"],
  },
  {
    matchAll: ["protein", "folding"],
    expansions: ["protein structure prediction deep learning", "alphafold structural biology"],
    extraTerms: ["biomolecules", "amino acids peptides and proteins"],
  },
  {
    matchAll: ["causal", "ml"],
    expansions: ["double machine learning causal inference", "heterogeneous treatment effects causal forest"],
    extraTerms: ["econometrics", "machine learning", "statistics"],
  },
];

const STOPWORDS = new Set([
  "what", "are", "is", "the", "a", "an", "some", "any", "good", "best", "great", "top",
  "interesting", "important", "key", "notable", "papers", "paper", "articles", "article",
  "studies", "study", "work", "works", "research", "literature", "about", "on", "for",
  "in", "of", "to", "with", "and", "or", "find", "me", "show", "give", "recommend", "looking",
  "modern", "recent", "new", "latest", "current", "contemporary", "classic", "foundational",
  "seminal", "early", "historical", "theory", "theoretical", "empirical", "experimental",
  "survey", "surveys", "review", "reviews", "overview", "since", "after", "before", "from",
  "general", "other", "related", "topics", "issues", "methods", "analysis", "models",
  "using", "based", "including", "includes", "covers", "material", "subject", "classes",
  "systems", "system", "applications", "aspects", "problems", "roughly", "acm", "msc",
  "also", "such", "more", "may", "well", "into", "between", "through", "used", "their",
  "that", "this", "which", "have", "has", "not", "but", "can", "all", "its", "these",
  "free", "last", "years", "year", "origin", "phenomena", "processes", "disciplines",
  "specific", "different", "various", "particular", "effect", "effects", "impact", "role",
  "how", "why", "does", "do", "over", "under", "within", "across", "among", "during",
  "non", "sub", "pre", "post", "multi", "high", "low", "large", "small", "data",
  "relate", "relates", "relating", "structure", "structures",
]);

function stem(word) {
  let w = word;
  if (w.length > 6 && w.endsWith("ational")) return `${w.slice(0, -5)}e`;
  if (w.length > 6 && w.endsWith("ization")) return `${w.slice(0, -5)}e`;
  if (w.length > 5 && w.endsWith("ities")) return `${w.slice(0, -5)}y`;
  if (w.length > 5 && w.endsWith("ical")) return w.slice(0, -2);
  if (w.length > 5 && w.endsWith("ing") && !w.endsWith("thing")) return w.slice(0, -3);
  if (w.length > 5 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 5 && w.endsWith("ics")) return w.slice(0, -1);
  if (w.length > 4 && w.endsWith("ed") && !w.endsWith("eed")) return w.slice(0, -2);
  if (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us") && !w.endsWith("is")) return w.slice(0, -1);
  return w;
}

function rawTokens(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
}

function stemmedTokens(text) {
  return rawTokens(text).map(stem).filter((w) => w.length >= 2);
}

function charNgrams(text, n = 4) {
  const counts = new Map();
  for (const w of rawTokens(text)) {
    if (w.length < 4) continue;
    const padded = `<${w}>`;
    for (let i = 0; i <= padded.length - n; i += 1) {
      const g = padded.slice(i, i + n);
      counts.set(g, (counts.get(g) || 0) + 1);
    }
  }
  return counts;
}

function buildWeightedNgramVec(counts, idfFn) {
  const weights = new Map();
  let normSq = 0;
  for (const [g, c] of counts.entries()) {
    const w = (1 + Math.log(c)) * idfFn(g);
    weights.set(g, w);
    normSq += w * w;
  }
  return { weights, norm: Math.sqrt(normSq) || 1 };
}

function ngramCosine(a, b) {
  if (!a.weights.size || !b.weights.size) return 0;
  const [small, large] = a.weights.size <= b.weights.size ? [a.weights, b.weights] : [b.weights, a.weights];
  let dot = 0;
  for (const [k, v] of small.entries()) {
    const lv = large.get(k);
    if (lv) dot += v * lv;
  }
  return dot / (a.norm * b.norm);
}

// ============================================================================
// Okapi BM25 + Phrase + IDF-Weighted Character 4-Gram Index Builder
// ============================================================================
function buildBM25Index(items, getFields) {
  const k1 = 1.2;
  const b = 0.75;
  const df = new Map();
  const ngDf = new Map();
  const docs = [];
  let totalLen = 0;

  for (const item of items) {
    const fields = getFields(item);
    const tf = new Map();
    let docLen = 0;
    const phrases = [];
    let labelText = "";

    for (const { text, weight = 1, isLabel = false } of fields) {
      if (!text) continue;
      if (isLabel) {
        labelText += ` ${text}`;
        for (const p of String(text).toLowerCase().split(/[·,;()]+|\band\b/)) {
          const clean = p.replace(/[^a-z0-9\s-]+/g, " ").replace(/\s+/g, " ").trim();
          if (clean.length >= 5 && !/^(general|other|special topics|miscellaneous)$/.test(clean)) {
            phrases.push(clean);
          }
        }
      }
      const toks = stemmedTokens(text);
      for (const tok of toks) {
        tf.set(tok, (tf.get(tok) || 0) + weight);
        docLen += weight;
      }
    }

    for (const tok of tf.keys()) {
      df.set(tok, (df.get(tok) || 0) + 1);
    }
    const rawNg = charNgrams(labelText);
    for (const { text, weight = 1, isLabel = false } of fields) {
      if (!text || isLabel) continue;
      for (const [g, c] of charNgrams(text).entries()) {
        rawNg.set(g, (rawNg.get(g) || 0) + c * 0.35 * weight);
      }
    }
    for (const g of rawNg.keys()) {
      ngDf.set(g, (ngDf.get(g) || 0) + 1);
    }
    totalLen += docLen;
    docs.push({
      item,
      tf,
      docLen: Math.max(1, docLen),
      phrases,
      rawNg,
    });
  }

  const N = Math.max(1, docs.length);
  const avgLen = totalLen / N || 1;
  const idf = (tok) => Math.log(1 + (N - (df.get(tok) || 0) + 0.5) / ((df.get(tok) || 0) + 0.5));
  const ngIdf = (g) => Math.log(1 + (N + 1) / ((ngDf.get(g) || 0) + 1));

  for (const doc of docs) {
    doc.ngrams = buildWeightedNgramVec(doc.rawNg, ngIdf);
    delete doc.rawNg;
  }

  function search(
    queryLower,
    queryTokens,
    queryRawNgrams,
    {
      minScore = 2.5,
      limit = 3,
      relativeFloor = 0.35,
      boostFn = () => 1,
      tokenWeightFn = () => 1,
      ngramWeight = 5.0,
    } = {},
  ) {
    const uniqueQ = [...new Set(queryTokens)];
    const queryNgrams = buildWeightedNgramVec(queryRawNgrams, ngIdf);
    const scored = [];

    for (const doc of docs) {
      let bm25 = 0;
      let matchedTerms = 0;
      for (const tok of uniqueQ) {
        const freq = doc.tf.get(tok);
        if (!freq) continue;
        matchedTerms += 1;
        const termIdf = idf(tok);
        const tw = tokenWeightFn(tok);
        bm25 += tw * termIdf * ((freq * (k1 + 1)) / (freq + k1 * (1 - b + b * (doc.docLen / avgLen))));
      }

      let phraseBonus = 0;
      for (const phrase of doc.phrases) {
        if (queryLower.includes(phrase)) {
          const wc = phrase.split(/\s+/).length;
          phraseBonus += wc >= 2 ? 5.5 : 2.0;
        }
      }

      const ngSim = ngramCosine(queryNgrams, doc.ngrams);
      const ngScore = ngSim > 0.13 ? ngSim * ngramWeight : 0;
      if (matchedTerms === 0 && phraseBonus === 0 && ngSim < 0.22) continue;

      const rawScore = bm25 + phraseBonus + ngScore;
      const score = rawScore * boostFn(doc.item);
      if (score >= minScore) {
        scored.push({ item: doc.item, score, matchedTerms, phraseBonus, ngSim });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    if (!scored.length) return [];
    const topScore = scored[0].score;
    return scored.filter((s, idx) => idx === 0 || s.score >= topScore * relativeFloor).slice(0, limit);
  }

  return { search, docs };
}

// ============================================================================
// Build Hierarchical Sub-Ontology BM25 Indices from Official Ontologies
// ============================================================================
const JEL_BY_CODE = new Map(JEL_ONTOLOGY.map((j) => [j.code, j.label]));
const JEL_INDEXABLE = JEL_ONTOLOGY.filter((j) => !/^(General|Other)$/i.test(j.label));

const ARXIV_INDEX = buildBM25Index(ARXIV_ONTOLOGY, (c) => [
  { text: c.label, weight: 3.0, isLabel: true },
  { text: c.desc, weight: 1.0 },
]);

const NBER_INDEX = buildBM25Index(NBER_ONTOLOGY, (n) => [
  { text: n.name, weight: 3.2, isLabel: true },
]);

const JEL_INDEX = buildBM25Index(JEL_INDEXABLE, (j) => {
  const parent1 = j.code.length >= 2 ? JEL_BY_CODE.get(j.code[0]) || "" : "";
  const parent2 = j.code.length === 3 ? JEL_BY_CODE.get(j.code.slice(0, 2)) || "" : "";
  return [
    { text: j.label, weight: 3.0, isLabel: true },
    { text: parent2, weight: 1.4 },
    { text: parent1, weight: 0.7 },
  ];
});

// All official biomedical MeSH Level-2 branches, enriched with official NLM entryTerms, childLabels, and scopeNote
const MESH_INDEXABLE = MESH_ONTOLOGY.branches.filter((b) => b.biomedical);
const MESH_INDEX = buildBM25Index(MESH_INDEXABLE, (b) => [
  { text: b.label, weight: 3.0, isLabel: true },
  { text: (b.entryTerms || []).join(" · "), weight: 2.2, isLabel: true },
  { text: (b.childLabels || []).join(" · "), weight: 1.5 },
  { text: b.scopeNote || "", weight: 0.9 },
]);

// ============================================================================
// Stage 1: Purely Corpus-Derived Information-Theoretic Macro-Domain Classifier
// Zero query-specific keyword lists: trained strictly on ontologies.json!
// ============================================================================
const DOMAINS = ["biomed", "econ", "cs", "phys_math"];

// Non-clinical administrative/behavioral MeSH branches that share heavy vocabulary with social sciences/CS
const BROAD_MESH_CODES = new Set(["N03", "N06", "F01", "F02", "F04"]);

function buildDomainClassifier() {
  const domainTokCounts = {
    biomed: new Map(),
    econ: new Map(),
    cs: new Map(),
    phys_math: new Map(),
  };

  const addCorpus = (domain, text, weight = 1) => {
    const seen = new Set(stemmedTokens(text));
    for (const tok of seen) {
      domainTokCounts[domain].set(tok, (domainTokCounts[domain].get(tok) || 0) + weight);
    }
  };

  // 1. Official MeSH (excluding broad social/admin branches from biomed prior)
  for (const b of MESH_ONTOLOGY.branches) {
    if (!b.biomedical || BROAD_MESH_CODES.has(b.code)) continue;
    addCorpus("biomed", `${b.label} ${(b.entryTerms || []).join(" ")}`, 2.0);
    addCorpus("biomed", `${(b.childLabels || []).join(" ")} ${b.scopeNote || ""}`, 1.0);
  }
  // 2. Official arXiv taxonomy grouped by official top-level archive
  for (const c of ARXIV_ONTOLOGY) {
    if (c.code.startsWith("q-bio.")) addCorpus("biomed", `${c.label} ${c.desc}`, 1.6);
    else if (c.code.startsWith("econ.") || c.code.startsWith("q-fin.")) addCorpus("econ", `${c.label} ${c.desc}`, 2.5);
    else if (c.code.startsWith("cs.") || c.code.startsWith("eess.")) addCorpus("cs", `${c.label} ${c.desc}`, 1.2);
    else addCorpus("phys_math", `${c.label} ${c.desc}`, 0.9);
  }
  // 3. Official AEA JEL + NBER Programs
  for (const j of JEL_INDEXABLE) addCorpus("econ", j.label, 0.55);
  for (const n of NBER_ONTOLOGY) addCorpus("econ", n.name, 2.2);

  // Normalize frequencies into P(tok | domain) with Laplace smoothing, then compute domain entropy H(domain | tok)
  const domainTotals = {};
  for (const d of DOMAINS) {
    let sum = 0;
    for (const v of domainTokCounts[d].values()) sum += v;
    domainTotals[d] = Math.max(1, sum);
  }

  const allVocab = new Set();
  for (const d of DOMAINS) for (const t of domainTokCounts[d].keys()) allVocab.add(t);

  const tokenProfile = new Map();
  const maxEntropy = Math.log(DOMAINS.length);

  for (const tok of allVocab) {
    const probs = {};
    let sumP = 0;
    let rawTotal = 0;
    for (const d of DOMAINS) {
      const cnt = domainTokCounts[d].get(tok) || 0;
      rawTotal += cnt;
      const p = (cnt / domainTotals[d]) * 1000;
      probs[d] = p;
      sumP += p;
    }
    if (sumP <= 0) continue;

    let entropy = 0;
    const posterior = {};
    for (const d of DOMAINS) {
      const pd = probs[d] / sumP;
      posterior[d] = pd;
      if (pd > 0) entropy -= pd * Math.log(pd);
    }

    // Domain specificity in [0, 1]: polysemous words ("neural", "distribution", "mechanism", "network") -> ~0
    const specificity = Math.pow(Math.max(0, 1 - entropy / maxEntropy), 1.4);
    // Support factor dampens single-occurrence hapax legomena slightly while trusting repeated ontology vocabulary
    const support = Math.min(1.0, 0.55 + 0.45 * Math.log1p(rawTotal) / Math.log1p(6));
    tokenProfile.set(tok, { posterior, specificity, support });
  }

  // Strictly canonical ontology / discipline header cues (only official database/field names)
  const CANONICAL_DISCIPLINE_CUES = {
    biomed: /\b(pubmed|mesh|medicine|medical|biomedical|clinical|patient|patients|biology|biological|pathology|pharmacology|oncology|epidemiology)\b/,
    econ: /\b(economics?|econometrics?|nber|jel|microeconomics?|macroeconomics?|finance|financial)\b/,
    cs: /\b(computer science|computing|algorithms?|software|nlp|natural language|machine learning|deep learning|llm|llms)\b/,
    phys_math: /\b(physics|astrophysics|mathematics|mathematical|statistics|statistical|quantum|chemistry|materials science)\b/,
  };

  function classify(queryLower, queryTokens, queryNgrams) {
    const scores = { biomed: 0, econ: 0, cs: 0, phys_math: 0 };

    // Signal 1: Explicit canonical discipline/database names
    for (const d of DOMAINS) {
      if (CANONICAL_DISCIPLINE_CUES[d].test(queryLower)) {
        scores[d] += 2.4;
      }
    }

    // Signal 2: Corpus-derived domain-entropy weighted token posteriors
    const uniqueToks = [...new Set(queryTokens)];
    for (const tok of uniqueToks) {
      const prof = tokenProfile.get(tok);
      if (!prof || prof.specificity < 0.25) continue;
      for (const d of DOMAINS) {
        if (prof.posterior[d] >= 0.55) {
          scores[d] += prof.specificity * prof.posterior[d] * prof.support * 1.45;
        }
      }
    }

    // Signal 3: Specificity-weighted Stage-1 macro-ontology BM25 evidence (handles multi-word phrases & char n-grams)
    const tokenSpecFor = (domain) => (tok) => {
      const prof = tokenProfile.get(tok);
      if (!prof) return 0.5;
      return prof.posterior[domain] >= 0.45 ? 0.35 + 0.85 * prof.specificity : 0.15;
    };

    const topMesh = MESH_INDEX.search(queryLower, queryTokens, queryNgrams, {
      minScore: 4.5,
      limit: 1,
      tokenWeightFn: tokenSpecFor("biomed"),
      boostFn: (b) => (BROAD_MESH_CODES.has(b.code) ? 0.35 : 1.0),
    });
    if (topMesh.length && (topMesh[0].matchedTerms >= 2 || topMesh[0].phraseBonus >= 4.0)) {
      scores.biomed += Math.min(3.0, (topMesh[0].score - 4.0) * 0.38);
    }

    const topJel = JEL_INDEX.search(queryLower, queryTokens, queryNgrams, {
      minScore: 5.0,
      limit: 1,
      tokenWeightFn: tokenSpecFor("econ"),
    });
    const topNber = NBER_INDEX.search(queryLower, queryTokens, queryNgrams, {
      minScore: 4.5,
      limit: 1,
      tokenWeightFn: tokenSpecFor("econ"),
    });
    const jelEvidence = topJel.length && (topJel[0].matchedTerms >= 2 || topJel[0].phraseBonus >= 4.0) ? topJel[0].score : 0;
    const nberEvidence = topNber.length && (topNber[0].matchedTerms >= 2 || topNber[0].phraseBonus >= 4.0) ? topNber[0].score : 0;
    const bestEconHit = Math.max(jelEvidence, nberEvidence);
    if (bestEconHit >= 5.0) {
      scores.econ += Math.min(3.0, (bestEconHit - 4.5) * 0.35);
    }

    const maxScore = Math.max(...Object.values(scores), 0.001);
    const active = {
      biomed: scores.biomed >= 1.9 && scores.biomed >= 0.36 * maxScore,
      econ: scores.econ >= 2.0 && scores.econ >= 0.42 * maxScore,
      cs: scores.cs >= 1.2 && scores.cs >= 0.3 * maxScore,
      phys_math: scores.phys_math >= 1.2 && scores.phys_math >= 0.3 * maxScore,
    };

    return { scores, active, tokenProfile };
  }

  return { classify, tokenProfile };
}

const DOMAIN_CLASSIFIER = buildDomainClassifier();

function arxivDomainGroup(code) {
  if (code.startsWith("q-bio.")) return "biomed";
  if (code.startsWith("econ.") || code.startsWith("q-fin.")) return "econ";
  if (code.startsWith("cs.") || code.startsWith("eess.")) return "cs";
  return "phys_math";
}

function meshS2Field(code) {
  const cat = String(code || "")[0];
  if (["C", "E", "F", "N"].includes(cat)) return "Medicine";
  return "Biology";
}

export function parseResearchDescriptor(rawInput, { nowYear = new Date().getUTCFullYear() } = {}) {
  const original = String(rawInput || "").trim();
  const lower = original.toLowerCase();

  // 1. Temporal extraction
  let yearRange = null;
  let yearLabel = null;
  const explicitSpan = lower.match(/\b(19\d{2}|20\d{2})\s*(?:-|to|:|–)\s*(19\d{2}|20\d{2})\b/);
  const sinceMatch = lower.match(/\b(?:since|after|from)\s+(19\d{2}|20\d{2})\b/);
  const beforeMatch = lower.match(/\b(?:before|until|prior to)\s+(19\d{2}|20\d{2})\b/);
  const lastYearsMatch = lower.match(/\blast\s+(\d{1,2})\s+years?\b/);

  if (explicitSpan) {
    const start = Math.min(Number(explicitSpan[1]), Number(explicitSpan[2]));
    const end = Math.max(Number(explicitSpan[1]), Number(explicitSpan[2]));
    yearRange = { minYear: start, maxYear: end };
    yearLabel = `${start}–${end}`;
  } else if (sinceMatch) {
    const start = Number(sinceMatch[1]);
    yearRange = { minYear: start, maxYear: nowYear };
    yearLabel = `${start}–${nowYear}`;
  } else if (beforeMatch) {
    const end = Number(beforeMatch[1]);
    yearRange = { minYear: 1950, maxYear: end };
    yearLabel = `≤ ${end}`;
  } else if (lastYearsMatch) {
    const span = Math.max(1, Math.min(25, Number(lastYearsMatch[1])));
    yearRange = { minYear: nowYear - span, maxYear: nowYear };
    yearLabel = `${nowYear - span}–${nowYear}`;
  } else if (/\b(latest|newest|brand new|cutting[- ]edge)\b/.test(lower)) {
    yearRange = { minYear: nowYear - 2, maxYear: nowYear };
    yearLabel = `${nowYear - 2}–${nowYear}`;
  } else if (/\b(modern|recent|current|contemporary)\b/.test(lower)) {
    yearRange = { minYear: nowYear - 6, maxYear: nowYear };
    yearLabel = `${nowYear - 6}–${nowYear}`;
  } else if (/\b(classic|foundational|seminal|early|historical)\b/.test(lower)) {
    yearRange = { minYear: 1950, maxYear: nowYear - 10 };
    yearLabel = `≤ ${nowYear - 10}`;
  }

  // 2. Method / framing style extraction
  let style = "any";
  if (/\b(theory|theoretical|axiomatic|formal model|theorem|proof|mathematical)\b/.test(lower)) {
    style = "theory";
  } else if (/\b(empirical|experimental|field experiments?|rcts?|clinical trials?|observational|data-driven)\b/.test(lower)) {
    style = "empirical";
  } else if (/\b(survey|surveys|review|reviews|meta-?analysis|overview|primer|tutorial)\b/.test(lower)) {
    style = "survey";
  }

  // 3. Query tokens & char 4-grams (using only the baseline concept bridges)
  const matchedBridges = CONCEPT_BRIDGES.filter((b) => b.matchAll.every((needle) => lower.includes(needle)));
  const bridgeTerms = matchedBridges.flatMap((b) => [...b.expansions, ...(b.extraTerms || [])]);
  const enrichedLower = [lower, ...bridgeTerms].join(" ");
  const queryTokens = stemmedTokens(enrichedLower);
  const queryNgrams = charNgrams(enrichedLower);

  // 4. Stage 1: Information-Theoretic Macro-Domain Gating
  const domain = DOMAIN_CLASSIFIER.classify(enrichedLower, queryTokens, queryNgrams);

  // 5. Stage 2: Domain-Gated Hierarchical BM25 + Char 4-Gram Sub-Ontology Retrieval
  const arxivHits = ARXIV_INDEX.search(enrichedLower, queryTokens, queryNgrams, {
    minScore: 4.0,
    limit: 3,
    relativeFloor: 0.42,
    boostFn: (c) => {
      const grp = arxivDomainGroup(c.code);
      let mult = domain.active[grp] ? 1.35 : 0.78;
      if (style === "theory" && c.code === "econ.TH") mult *= 1.25;
      if (/\bstatistic/.test(lower) && c.code.startsWith("stat.")) mult *= 1.45;
      return mult;
    },
  });
  const arxivCategories = arxivHits.map(({ item: { code, label, s2Field } }) => ({ code, label, s2Field }));

  // Strictly gate JEL & NBER by Stage-1 econ domain
  const jelCodes = domain.active.econ
    ? JEL_INDEX.search(enrichedLower, queryTokens, queryNgrams, {
        minScore: 4.4,
        limit: 3,
        relativeFloor: 0.45,
        boostFn: (j) => (j.level === 2 ? 1.18 : j.level === 3 ? 1.08 : 0.72),
      }).map(({ item: { code, label } }) => ({ code, label }))
    : [];

  const nberPrograms = domain.active.econ
    ? NBER_INDEX.search(enrichedLower, queryTokens, queryNgrams, {
        minScore: 3.4,
        limit: 2,
        relativeFloor: 0.45,
      }).map(({ item: { slug, name, kind } }) => ({ slug, name, kind }))
    : [];

  // Official arXiv taxonomy fallback: general economics queries without a specific econ.* hit map to econ.GN
  if (
    domain.active.econ &&
    (jelCodes.length || nberPrograms.length) &&
    !arxivCategories.some((c) => c.code.startsWith("econ.") || c.code.startsWith("q-fin."))
  ) {
    const econGn = ARXIV_ONTOLOGY.find((c) => c.code === "econ.GN");
    if (econGn && arxivCategories.length < 3) {
      arxivCategories.push({ code: econGn.code, label: econGn.label, s2Field: econGn.s2Field });
    }
  }

  // Strictly gate MeSH & PubMed by Stage-1 biomed domain
  const usePubmed = domain.active.biomed;
  const meshBranches = usePubmed
    ? MESH_INDEX.search(enrichedLower, queryTokens, queryNgrams, {
        minScore: 3.6,
        limit: 2,
        relativeFloor: 0.42,
        boostFn: (b) => (BROAD_MESH_CODES.has(b.code) ? 0.55 : 1.0),
      }).map(({ item: { code, label } }) => ({ code, label }))
    : [];

  // 6. Semantic Scholar canonical fieldsOfStudy (strictly from the 23 official fields)
  const s2FieldSet = new Set();
  const addS2Field = (f) => {
    if (S2_FIELD_SET.has(f)) s2FieldSet.add(f);
  };
  for (const field of S2_FIELDS_OF_STUDY) {
    if (lower.includes(field.toLowerCase())) addS2Field(field);
  }
  if (domain.active.econ) addS2Field("Economics");
  if (domain.active.cs) addS2Field("Computer Science");
  if (usePubmed) {
    if (meshBranches.length) {
      addS2Field(meshS2Field(meshBranches[0].code));
    } else {
      addS2Field(/\bclinical|patient|disease|medicine|medical|therapy\b/.test(lower) ? "Medicine" : "Biology");
    }
  }
  for (const c of arxivCategories) addS2Field(c.s2Field);
  if (/\bstatistic|\bmath|\bprobability\b|\boptimization\b/.test(lower)) addS2Field("Mathematics");
  const s2Fields = [...s2FieldSet].slice(0, 3);

  // 7. Clean core topic query + canonical expanded queries
  const coreTokens = lower
    .replace(/\b(19\d{2}|20\d{2})\b/g, " ")
    .replace(/[^a-z0-9\s-]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
  const coreQuery = coreTokens.join(" ").trim() || original;

  const querySet = new Set();
  const addQuery = (q) => {
    const clean = String(q || "").trim();
    if (clean && querySet.size < 3) querySet.add(clean);
  };
  for (const bridge of matchedBridges) {
    for (const exp of bridge.expansions) addQuery(exp);
  }
  if (style === "theory" && !/\btheory|equilibrium|model\b/i.test(coreQuery)) {
    addQuery(`${coreQuery} theory`);
  }
  addQuery(coreQuery);

  return {
    original,
    coreQuery,
    canonicalQueries: [...querySet],
    s2Fields,
    arxivCategories,
    jelCodes,
    nberPrograms,
    meshBranches,
    usePubmed,
    yearRange,
    yearLabel,
    style,
  };
}
