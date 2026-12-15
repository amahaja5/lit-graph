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

const BIOMED_CUES = [
  "clinical trial", "clinical trials", "patient", "patients", "disease", "diseases",
  "therapy", "therapies", "drug", "drugs", "protein", "proteins", "crispr", "gene",
  "genes", "genomic", "genomics", "cancer", "oncology", "tumor", "neoplasm",
  "vaccine", "epidemiology", "biomarker", "cardiovascular", "neuroscience",
  "immunology", "microbiome", "diagnosis", "pubmed", "mesh", "biomedical",
  "medicine", "medical", "randomized controlled", "cohort study", "pharmacology",
  "alzheimer", "diabetes", "infection", "virus", "bacteria", "cell biology",
];

const CONVERSATIONAL_STOP = new Set([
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
]);

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !CONVERSATIONAL_STOP.has(w));
}

function stemLight(word) {
  if (word.length > 5 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && word.endsWith("s") && !word.endsWith("ss") && !word.endsWith("us")) return word.slice(0, -1);
  return word;
}

function tokenSet(text) {
  return new Set(tokenize(text).map(stemLight));
}

function buildIndexedCollection(items, getLabel, getDesc = () => "") {
  const docFreq = new Map();
  const prepared = items.map((item) => {
    const labelRaw = String(getLabel(item) || "");
    const descRaw = String(getDesc(item) || "");
    const labelTokens = tokenSet(labelRaw);
    const descTokens = tokenSet(descRaw);
    const allTokens = new Set([...labelTokens, ...descTokens]);
    for (const tok of allTokens) {
      docFreq.set(tok, (docFreq.get(tok) || 0) + 1);
    }
    // Extract meaningful multi-word phrases from label (split on · , ; and)
    const labelPhrases = labelRaw
      .toLowerCase()
      .split(/[·,;()]+|\band\b/)
      .map((s) => s.replace(/[^a-z0-9\s-]+/g, " ").replace(/\s+/g, " ").trim())
      .filter((s) => s.length >= 5 && !/^(general|other|special topics|miscellaneous)$/.test(s));
    return { item, labelTokens, descTokens, labelPhrases };
  });

  const N = Math.max(1, prepared.length);
  const idf = (tok) => Math.log(1 + N / (1 + (docFreq.get(tok) || 0)));

  return { prepared, idf };
}

const ARXIV_INDEX = buildIndexedCollection(ARXIV_ONTOLOGY, (c) => c.label, (c) => c.desc);
const NBER_INDEX = buildIndexedCollection(NBER_ONTOLOGY, (n) => n.name);
const JEL_INDEX = buildIndexedCollection(
  JEL_ONTOLOGY.filter((j) => !/^(General|Other)$/i.test(j.label)),
  (j) => j.label,
);
const MESH_INDEX = buildIndexedCollection(
  MESH_ONTOLOGY.branches.filter((b) => b.biomedical),
  (b) => b.label,
);

function scoreIndex(index, queryLower, queryTokens, { minScore = 2.6, limit = 3, boostFn = () => 1 } = {}) {
  const scored = [];
  for (const entry of index.prepared) {
    let score = 0;

    // Strong reward for exact canonical phrase match inside the query
    for (const phrase of entry.labelPhrases) {
      if (queryLower.includes(phrase)) {
        const wordCount = phrase.split(/\s+/).length;
        score += wordCount >= 2 ? 6.5 : 3.2;
      }
    }

    // IDF-weighted token match against label (stronger) and description (lighter)
    let labelHits = 0;
    let descHits = 0;
    for (const tok of queryTokens) {
      const w = index.idf(tok);
      if (entry.labelTokens.has(tok)) {
        score += w * 1.9;
        labelHits += 1;
      } else if (entry.descTokens.has(tok)) {
        score += w * 0.72;
        descHits += 1;
      }
    }

    // Require either a phrase match, >=2 matching tokens, or a very rare single label match
    if (score < minScore) continue;
    if (labelHits === 0 && descHits < 2 && score < 5.0) continue;

    score *= boostFn(entry.item);
    if (score >= minScore) {
      scored.push({ item: entry.item, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.item);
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

  // 3. Domain concept bridges (expands everyday wording -> scholarly terminology before ontology matching)
  const matchedBridges = CONCEPT_BRIDGES.filter((b) => b.matchAll.every((needle) => lower.includes(needle)));
  const bridgeTerms = matchedBridges.flatMap((b) => [...b.expansions, ...(b.extraTerms || [])]);
  const enrichedLower = [lower, ...bridgeTerms].join(" ");
  const queryTokens = tokenSet(enrichedLower);

  // 4. Match against FULL official ontologies
  const arxivHits = scoreIndex(ARXIV_INDEX, enrichedLower, queryTokens, {
    minScore: 3.1,
    limit: 3,
    boostFn: (c) => (style === "theory" && c.code === "econ.TH" ? 1.25 : 1.0),
  });
  const arxivCategories = arxivHits.map(({ code, label, s2Field }) => ({ code, label, s2Field }));

  // Check if query has economics/finance/policy signal before emitting JEL & NBER chips
  const rawJelHits = scoreIndex(JEL_INDEX, enrichedLower, queryTokens, {
    minScore: 4.0,
    limit: 3,
    boostFn: (j) => (j.level === 2 ? 1.15 : j.level === 3 ? 1.05 : 0.75),
  });
  const rawNberHits = scoreIndex(NBER_INDEX, enrichedLower, queryTokens, {
    minScore: 3.6,
    limit: 2,
  });

  const hasEconContext =
    /\becon|\bnber\b|\bjel\b|\bmarket|\bprice|\bpricing|\bwage|\blabor|\btax|\bbank|\bfinanc|\bgame theory|\bauction|\binflation|\bmonetary|\btrade|\bcorporate|\bpublic goods|\bcrowding out|\bpolicy|\bproductivity|\binnovation|\binsurance|\bhousing|\burban|\bhealth econ/.test(
      enrichedLower,
    ) || arxivCategories.some((c) => c.s2Field === "Economics");

  const jelCodes = hasEconContext ? rawJelHits.map(({ code, label }) => ({ code, label })) : [];
  const nberPrograms = hasEconContext ? rawNberHits.map(({ slug, name, kind }) => ({ slug, name, kind })) : [];

  // MeSH biomedical branches & PubMed activation
  const rawMeshHits = scoreIndex(MESH_INDEX, enrichedLower, queryTokens, {
    minScore: 3.8,
    limit: 2,
  });
  const hasBiomedCue = BIOMED_CUES.some((cue) => lower.includes(cue)) || arxivCategories.some((c) => c.s2Field === "Biology");
  const meshBranches = hasBiomedCue || rawMeshHits.length > 0 ? rawMeshHits.map(({ code, label }) => ({ code, label })) : [];
  const usePubmed = hasBiomedCue || meshBranches.length > 0;

  // 5. Semantic Scholar canonical fieldsOfStudy (strictly from the 23 official fields!)
  const s2FieldSet = new Set();
  const addS2Field = (f) => {
    if (S2_FIELD_SET.has(f)) s2FieldSet.add(f);
  };
  for (const field of S2_FIELDS_OF_STUDY) {
    if (lower.includes(field.toLowerCase())) addS2Field(field);
  }
  for (const c of arxivCategories) addS2Field(c.s2Field);
  if (jelCodes.length || nberPrograms.length) addS2Field("Economics");
  if (usePubmed) {
    addS2Field(/\bclinical|patient|disease|therapy|medicine|medical|epidemiology|oncology|cardiovascular|cancer\b/.test(lower) ? "Medicine" : "Biology");
  }
  const s2Fields = [...s2FieldSet].slice(0, 3);

  // 6. Clean core topic query + canonical expanded queries
  const coreTokens = lower
    .replace(/\b(19\d{2}|20\d{2})\b/g, " ")
    .replace(/[^a-z0-9\s-]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !CONVERSATIONAL_STOP.has(w));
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
