export const VIBE_MODE_CLOSE = "close";
export const VIBE_MODE_BALANCED = "balanced";
export const VIBE_MODE_BRIDGES = "bridges";

export const FOCUS_ALL = "all";
export const FOCUS_METHODOLOGY = "methodology";
export const FOCUS_CRITIQUES = "critiques";

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "into",
  "is", "it", "of", "on", "or", "that", "the", "their", "this", "to", "using",
  "via", "with", "based", "toward", "towards", "study", "analysis", "paper",
]);

const CRITIQUE_PATTERNS = [
  /\brebuttal\b/i,
  /\bcomment on\b/i,
  /\breply to\b/i,
  /\bresponse to\b/i,
  /\brevisit(?:ing|ed)?\b/i,
  /\bre-?examin(?:e|ing|ation)\b/i,
  /\breplicat(?:e|ing|ion)\b/i,
  /\breproduc(?:e|ing|ibility)\b/i,
  /\bfails? to\b/i,
  /\bcontrary to\b/i,
  /\bcontradict/i,
  /\blimitation/i,
  /\bflaw(?:ed|s)?\b/i,
  /\boverestimat/i,
  /\bunderestimat/i,
  /\bcritiqu/i,
  /\bchalleng(?:e|es|ing)\b/i,
  /\berratum\b|\bcorrigend|\bretract/i,
  /\bhowever\b.*\b(?:not|fail|lack|bias|poor|worse|unable)/i,
  /\bdo(?:es)? not (?:hold|replicate|generalize|scale)/i,
];

const METHODOLOGY_PATTERNS = [
  /\bmethod(?:ology|s)?\b/i,
  /\binstead of\b/i,
  /\breplac(?:e|es|ing)\b/i,
  /\bexten(?:d|ds|ding|sion)\b/i,
  /\badapt(?:s|ed|ing|ation)?\b/i,
  /\bimprov(?:e|es|ing|ed)\b/i,
  /\bmodif(?:y|ies|ied|ying)\b/i,
  /\bestimator\b|\barchitecture\b|\balgorithm\b|\bframework\b/i,
  /\bablation\b|\bvariant\b|\bgeneraliz(?:e|es|ing|ation)\b/i,
];

const SURVEY_TITLE_PATTERNS = [
  /\ba survey\b/i,
  /\bsurvey of\b/i,
  /\bsystematic review\b/i,
  /\bliterature review\b/i,
  /\bcomprehensive review\b/i,
  /\bmeta-?analysis\b/i,
  /:\s*a review$/i,
];

export function isExplicitPaperIdentifier(rawInput) {
  const value = String(rawInput || "").trim();
  if (!value) return false;
  if (/^(DOI|ARXIV|PMID|PMCID|NBER|CORPUSID|MAG|ACL|URL):/i.test(value)) return true;
  if (/^10\.\d{4,9}\/\S+$/i.test(value)) return true;
  if (/^[a-f0-9]{40}$/i.test(value)) return true;
  if (/^https?:\/\/(?:www\.)?(?:arxiv\.org|nber\.org|doi\.org|semanticscholar\.org|pubmed\.ncbi\.nlm\.nih\.gov)\//i.test(value)) {
    return true;
  }
  return false;
}

export function decodeUnitVector(base64Int8) {
  if (typeof base64Int8 !== "string" || !base64Int8.trim()) return null;
  try {
    let bytes;
    if (typeof Buffer !== "undefined") {
      const buf = Buffer.from(base64Int8, "base64");
      bytes = new Int8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } else {
      const binary = atob(base64Int8);
      bytes = new Int8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
    }
    if (!bytes.length) return null;
    const out = new Float32Array(bytes.length);
    let normSq = 0;
    for (let i = 0; i < bytes.length; i += 1) {
      const val = bytes[i] / 127;
      out[i] = val;
      normSq += val * val;
    }
    const norm = Math.sqrt(normSq);
    if (!Number.isFinite(norm) || norm <= 0) return null;
    for (let i = 0; i < out.length; i += 1) {
      out[i] /= norm;
    }
    return out;
  } catch {
    return null;
  }
}

export function cosineSimilarity(vecA, vecB) {
  if (!vecA || !vecB || vecA.length !== vecB.length || vecA.length === 0) return null;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i += 1) {
    const a = vecA[i];
    const b = vecB[i];
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  const denom = Math.sqrt(normA * normB);
  if (!Number.isFinite(denom) || denom <= 0) return null;
  return Math.max(-1, Math.min(1, dot / denom));
}

export function buildRocchioVibeVector({
  seedVector = null,
  positiveVectors = [],
  negativeVectors = [],
  weights = {},
} = {}) {
  const validPos = positiveVectors.filter((v) => v && v.length > 0);
  const validNeg = negativeVectors.filter((v) => v && v.length > 0);
  const base = seedVector && seedVector.length > 0 ? seedVector : validPos[0] || null;
  if (!base) return null;

  const dims = base.length;
  const wSeed = weights.seed ?? 1.0;
  const wPos = weights.positive ?? 0.65;
  const wNeg = weights.negative ?? 0.45;
  const acc = new Float32Array(dims);

  if (seedVector && seedVector.length === dims) {
    for (let i = 0; i < dims; i += 1) acc[i] += wSeed * seedVector[i];
  }
  if (validPos.length > 0) {
    const scale = wPos / validPos.length;
    for (const vec of validPos) {
      if (vec.length !== dims) continue;
      for (let i = 0; i < dims; i += 1) acc[i] += scale * vec[i];
    }
  }
  if (validNeg.length > 0) {
    const scale = wNeg / validNeg.length;
    for (const vec of validNeg) {
      if (vec.length !== dims) continue;
      for (let i = 0; i < dims; i += 1) acc[i] -= scale * vec[i];
    }
  }

  let normSq = 0;
  for (let i = 0; i < dims; i += 1) normSq += acc[i] * acc[i];
  const norm = Math.sqrt(normSq);
  if (!Number.isFinite(norm) || norm <= 1e-8) {
    return seedVector ? Float32Array.from(seedVector) : null;
  }
  for (let i = 0; i < dims; i += 1) acc[i] /= norm;
  return acc;
}

export function tokenizePaper(paper) {
  const text = [
    paper?.title || "",
    paper?.tldr || "",
    paper?.abstract || "",
    ...(Array.isArray(paper?.fieldsOfStudy) ? paper.fieldsOfStudy : []),
  ].join(" ");
  const tokens = new Set();
  for (const word of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (word.length < 3 || STOPWORDS.has(word)) continue;
    tokens.add(word);
  }
  return tokens;
}

export function lexicalSimilarity(paperA, paperB) {
  const a = tokenizePaper(paperA);
  const b = tokenizePaper(paperB);
  if (!a.size || !b.size) return 0;
  let overlap = 0;
  for (const token of a) {
    if (b.has(token)) overlap += 1;
  }
  const union = a.size + b.size - overlap;
  return union > 0 ? overlap / union : 0;
}

export function isLikelySurvey(paper) {
  if (!paper) return false;
  const types = (Array.isArray(paper.publicationTypes) ? paper.publicationTypes : []).map((t) => t.toLowerCase());
  if (types.includes("review") || types.includes("metaanalysis")) return true;
  if (Number(paper.referenceCount) >= 120) return true;
  const title = String(paper.title || "");
  return SURVEY_TITLE_PATTERNS.some((re) => re.test(title));
}

export function computeCitationSpecificity(candidate) {
  const paper = candidate?.targetPaper || {};
  const refCount = Math.max(0, Number(paper.referenceCount) || 0);
  // Focused papers (e.g. 15-40 refs) score much higher than 350-ref surveys.
  const invBib = refCount > 0
    ? Math.min(1, Math.log2(18) / Math.log2(2 + Math.max(10, refCount)))
    : 0.45;

  const contextsCount = Array.isArray(candidate?.contexts) ? candidate.contexts.length : 0;
  const contextDepth = Math.min(1, contextsCount / 3);

  const intents = (Array.isArray(candidate?.intents) ? candidate.intents : []).map((i) => i.toLowerCase());
  const intentScore = intents.includes("methodology") || intents.includes("result")
    ? 1.0
    : intents.includes("background")
      ? 0.35
      : 0.5;

  const influentialBonus = candidate?.isInfluential ? 1.0 : 0.25;

  return clamp01(0.38 * invBib + 0.24 * contextDepth + 0.22 * intentScore + 0.16 * influentialBonus);
}

export function computeBayesianVelocity(paper, nowYear = new Date().getUTCFullYear()) {
  const citations = Math.max(0, Number(paper?.citationCount) || 0);
  const year = Number.isInteger(paper?.year) ? paper.year : null;
  if (year == null) return 0.3;
  const ageYears = Math.max(0.5, nowYear - year + 0.5);
  // Mild Bayesian shrinkage (prior ~6 citations/yr over 0.75 yr pseudo-age)
  const velocity = (citations + 4.5) / (ageYears + 0.75);
  // Log-saturated to [0, 1] so extreme citation counts never dwarf semantic relatedness.
  return clamp01(Math.log10(1 + velocity) / 3.0);
}

export function detectCritiqueScore(candidate, stanceEntry = null) {
  if (stanceEntry?.stance === "challenges_or_rebuts") {
    return clamp01(0.75 + 0.25 * (Number(stanceEntry.confidence) || 0.7));
  }
  if (stanceEntry?.stance === "replicates_or_audits") {
    return clamp01(0.65 + 0.25 * (Number(stanceEntry.confidence) || 0.7));
  }

  const paper = candidate?.targetPaper || {};
  const types = (Array.isArray(paper.publicationTypes) ? paper.publicationTypes : []).map((t) => t.toLowerCase());
  const intents = (Array.isArray(candidate?.intents) ? candidate.intents : []).map((i) => i.toLowerCase());
  const text = [paper.title || "", ...(Array.isArray(candidate?.contexts) ? candidate.contexts : [])].join(" ");

  let score = 0;
  if (types.includes("lettersandcomments") || types.includes("editorial")) score += 0.45;
  if (intents.includes("result")) score += 0.22;

  let cueHits = 0;
  for (const re of CRITIQUE_PATTERNS) {
    if (re.test(text)) cueHits += 1;
  }
  score += Math.min(0.65, cueHits * 0.26);
  return clamp01(score);
}

export function detectMethodologyScore(candidate, stanceEntry = null) {
  if (stanceEntry?.stance === "modifies_method") {
    return clamp01(0.75 + 0.25 * (Number(stanceEntry.confidence) || 0.7));
  }
  const paper = candidate?.targetPaper || {};
  const intents = (Array.isArray(candidate?.intents) ? candidate.intents : []).map((i) => i.toLowerCase());
  const text = [paper.title || "", ...(Array.isArray(candidate?.contexts) ? candidate.contexts : [])].join(" ");

  let score = 0;
  if (intents.includes("methodology")) score += 0.55;
  if (candidate?.isInfluential) score += 0.15;
  let hits = 0;
  for (const re of METHODOLOGY_PATTERNS) {
    if (re.test(text)) hits += 1;
  }
  score += Math.min(0.4, hits * 0.16);
  return clamp01(score);
}

export function computeCrossFieldScore(candidate, seedFields = []) {
  const targetFields = (Array.isArray(candidate?.targetPaper?.fieldsOfStudy) ? candidate.targetPaper.fieldsOfStudy : [])
    .map((f) => f.toLowerCase());
  const baseFields = (Array.isArray(seedFields) ? seedFields : []).map((f) => f.toLowerCase());
  if (!targetFields.length || !baseFields.length) return 0;
  const baseSet = new Set(baseFields);
  const novel = targetFields.filter((f) => !baseSet.has(f));
  if (!novel.length) return 0;
  // Purely outside primary field scores 1.0; partial overlap (bridge) scores 0.75.
  return novel.length === targetFields.length ? 1.0 : 0.75;
}

export function scoreRelatedness(candidate, context = {}) {
  const {
    seedPaper = null,
    vibeVector = null,
    vectors = null,
    vibeMode = VIBE_MODE_BALANCED,
    focus = FOCUS_ALL,
    sessionLinkCounts = null,
    stances = null,
    nowYear = new Date().getUTCFullYear(),
  } = context;

  const paper = candidate?.targetPaper || {};
  const paperId = paper.paperId;
  const candVec = vectors?.get?.(paperId) || null;
  const rawCosine = vibeVector && candVec ? cosineSimilarity(vibeVector, candVec) : null;
  const hasEmbedding = rawCosine != null;
  // SPECTER2 cosines typically sit in [0.45, 0.96]; remap to [0, 1] for crisp differentiation.
  const normSemantic = hasEmbedding
    ? clamp01((rawCosine - 0.45) / 0.50)
    : clamp01(lexicalSimilarity(seedPaper, paper) * 2.4);

  const seedFields = Array.isArray(seedPaper?.fieldsOfStudy) ? seedPaper.fieldsOfStudy : [];
  const crossFieldScore = computeCrossFieldScore(candidate, seedFields);
  const specificity = computeCitationSpecificity(candidate);
  const velocity = computeBayesianVelocity(paper, nowYear);
  const stanceEntry = stances?.get?.(paperId) || null;
  const critiqueScore = detectCritiqueScore(candidate, stanceEntry);
  const methodScore = detectMethodologyScore(candidate, stanceEntry);

  const linkCount = sessionLinkCounts?.get?.(paperId) || 1;
  const topology = clamp01((linkCount - 1) / 3);

  let vibeComponent = normSemantic;
  if (vibeMode === VIBE_MODE_BRIDGES) {
    // Reward the "adjacent possible" band (moderate-to-strong similarity + cross-field leap).
    const sweetSpot = Math.exp(-Math.pow((normSemantic - 0.62) / 0.32, 2));
    vibeComponent = clamp01(0.55 * sweetSpot + 0.45 * crossFieldScore);
  } else if (vibeMode === VIBE_MODE_CLOSE) {
    vibeComponent = clamp01(Math.pow(normSemantic, 1.15));
  }

  let score = candidate?.relation === "related"
    ? 0.68 * vibeComponent + 0.16 * topology + 0.16 * velocity
    : 0.50 * vibeComponent + 0.25 * specificity + 0.15 * topology + 0.10 * velocity;

  if (focus === FOCUS_METHODOLOGY) {
    score = 0.55 * score + 0.45 * methodScore;
  } else if (focus === FOCUS_CRITIQUES) {
    score = 0.45 * score + 0.55 * critiqueScore;
  }

  const reasons = buildReasons({
    candidate,
    paper,
    rawCosine,
    specificity,
    crossFieldScore,
    seedFields,
    critiqueScore,
    methodScore,
    stanceEntry,
    linkCount,
    nowYear,
  });

  return {
    score: clamp01(score),
    semanticSim: rawCosine != null ? rawCosine : normSemantic,
    hasEmbedding,
    specificity,
    topology,
    velocity,
    critiqueScore,
    methodScore,
    crossFieldScore,
    stance: stanceEntry?.stance || null,
    reasons,
  };
}

export function selectDynamicCandidates(candidates, topN, options = {}) {
  const limit = Math.max(0, Number(topN) || 0);
  if (limit === 0 || !Array.isArray(candidates) || !candidates.length) return [];

  const {
    dismissedIds = null,
    hideSurveys = false,
    yearRange = null,
    vibeMode = VIBE_MODE_BALANCED,
    focus = FOCUS_ALL,
    vectors = null,
    relation = null,
    seedYear = null,
    nowYear = new Date().getUTCFullYear(),
  } = options;

  let pool = candidates.filter((cand) => {
    const p = cand?.targetPaper;
    if (!p?.paperId) return false;
    if (dismissedIds?.has?.(p.paperId)) return false;
    if (hideSurveys && isLikelySurvey(p)) return false;
    if (yearRange) {
      if (yearRange.minYear != null && (!Number.isInteger(p.year) || p.year < yearRange.minYear)) return false;
      if (yearRange.maxYear != null && (!Number.isInteger(p.year) || p.year > yearRange.maxYear)) return false;
    }
    return true;
  });

  if (!pool.length) return [];

  const scored = pool.map((candidate) => ({
    candidate,
    meta: scoreRelatedness(candidate, { ...options, vibeMode, focus, nowYear }),
  }));

  scored.sort((a, b) => b.meta.score - a.meta.score || compareFallback(a.candidate, b.candidate));

  const mmrLambda = vibeMode === VIBE_MODE_CLOSE ? 0.86 : vibeMode === VIBE_MODE_BRIDGES ? 0.62 : 0.74;
  const shouldStratifyTime = relation === "citation" && vibeMode !== VIBE_MODE_CLOSE && limit >= 6;

  const picked = shouldStratifyTime
    ? selectEraStratifiedMMR(scored, limit, { seedYear, nowYear, vectors, mmrLambda })
    : selectMMR(scored, limit, { vectors, mmrLambda });

  return picked.map(({ candidate, meta }) => ({
    ...candidate,
    vibeMeta: meta,
  }));
}

function selectEraStratifiedMMR(scored, limit, { seedYear, nowYear, vectors, mmrLambda }) {
  const dated = scored.filter((item) => Number.isInteger(item.candidate?.targetPaper?.year));
  const years = [...new Set(dated.map((item) => item.candidate.targetPaper.year))].sort((a, b) => a - b);
  if (years.length < 3) {
    return selectMMR(scored, limit, { vectors, mmrLambda });
  }

  const minY = Number.isInteger(seedYear) ? Math.min(seedYear, years[0]) : years[0];
  const maxY = Math.max(years[years.length - 1], nowYear);
  const span = Math.max(1, maxY - minY);
  const cut1 = minY + Math.floor(span / 3);
  const cut2 = minY + Math.floor((2 * span) / 3);

  const buckets = [[], [], []];
  const undated = [];
  for (const item of scored) {
    const y = item.candidate?.targetPaper?.year;
    if (!Number.isInteger(y)) {
      undated.push(item);
    } else if (y <= cut1) {
      buckets[0].push(item);
    } else if (y <= cut2) {
      buckets[1].push(item);
    } else {
      buckets[2].push(item);
    }
  }

  const nonEmptyBuckets = buckets.filter((b) => b.length > 0);
  if (nonEmptyBuckets.length < 2) {
    return selectMMR(scored, limit, { vectors, mmrLambda });
  }

  const selected = [];
  const selectedIds = new Set();
  const minPerBucket = Math.max(1, Math.floor(limit / (nonEmptyBuckets.length + 1)));

  // Guarantee era representation first (using MMR against already-selected items).
  for (const bucket of nonEmptyBuckets) {
    const take = Math.min(minPerBucket, bucket.length, limit - selected.length);
    for (let k = 0; k < take; k += 1) {
      const next = pickNextMMR(bucket, selected, selectedIds, { vectors, mmrLambda });
      if (!next) break;
      selected.push(next);
      selectedIds.add(next.candidate.targetPaper.paperId);
    }
  }

  // Fill remaining slots from the full scored pool via global MMR.
  while (selected.length < limit) {
    const next = pickNextMMR(scored, selected, selectedIds, { vectors, mmrLambda });
    if (!next) break;
    selected.push(next);
    selectedIds.add(next.candidate.targetPaper.paperId);
  }

  return selected;
}

function selectMMR(scored, limit, { vectors, mmrLambda }) {
  const selected = [];
  const selectedIds = new Set();
  while (selected.length < limit) {
    const next = pickNextMMR(scored, selected, selectedIds, { vectors, mmrLambda });
    if (!next) break;
    selected.push(next);
    selectedIds.add(next.candidate.targetPaper.paperId);
  }
  return selected;
}

function pickNextMMR(pool, selected, selectedIds, { vectors, mmrLambda }) {
  let best = null;
  let bestVal = -Infinity;

  for (const item of pool) {
    const id = item.candidate?.targetPaper?.paperId;
    if (!id || selectedIds.has(id)) continue;

    let maxSim = 0;
    for (const chosen of selected) {
      const sim = candidatePairSimilarity(item.candidate.targetPaper, chosen.candidate.targetPaper, vectors);
      if (sim > maxSim) maxSim = sim;
    }

    const mmr = mmrLambda * item.meta.score - (1 - mmrLambda) * maxSim;
    if (mmr > bestVal) {
      bestVal = mmr;
      best = item;
    }
  }
  return best;
}

function candidatePairSimilarity(paperA, paperB, vectors) {
  const vecA = vectors?.get?.(paperA?.paperId);
  const vecB = vectors?.get?.(paperB?.paperId);
  if (vecA && vecB) {
    const cos = cosineSimilarity(vecA, vecB);
    if (cos != null) return clamp01((cos - 0.35) / 0.65);
  }
  const lex = lexicalSimilarity(paperA, paperB);
  const yearProx = Number.isInteger(paperA?.year) && Number.isInteger(paperB?.year) && paperA.year === paperB.year ? 0.2 : 0;
  return clamp01(lex * 0.8 + yearProx);
}

function buildReasons({
  candidate,
  paper,
  rawCosine,
  specificity,
  crossFieldScore,
  seedFields,
  critiqueScore,
  methodScore,
  stanceEntry,
  linkCount,
  nowYear,
}) {
  const reasons = [];
  if (candidate?.relation === "related") {
    reasons.push("Paper Radio cousin");
  }
  if (rawCosine != null) {
    reasons.push(`${Math.round(clamp01(rawCosine) * 100)}% vibe match`);
  }
  if (stanceEntry?.stance && stanceEntry.stance !== "background_mention") {
    const labelMap = {
      challenges_or_rebuts: "Challenges / rebuttal",
      modifies_method: "Modifies method",
      replicates_or_audits: "Replication / audit",
      extends_domain: "Extends to new domain",
    };
    reasons.push(labelMap[stanceEntry.stance] || stanceEntry.stance);
  } else {
    if (critiqueScore >= 0.45) reasons.push("Critique / replication cue");
    else if (methodScore >= 0.5) reasons.push("Methodology citation");
  }
  if (crossFieldScore >= 0.75) {
    const seedSet = new Set(seedFields.map((f) => f.toLowerCase()));
    const foreign = (paper.fieldsOfStudy || []).find((f) => !seedSet.has(f.toLowerCase()));
    if (foreign) reasons.push(`Cross-field: ${foreign}`);
  }
  if (Number(paper.referenceCount) > 0 && Number(paper.referenceCount) <= 45 && specificity >= 0.6) {
    reasons.push(`Focused (${paper.referenceCount} refs)`);
  }
  if (linkCount >= 2) {
    reasons.push(`Bridges ${linkCount} session papers`);
  }
  if (Number.isInteger(paper.year) && paper.year >= nowYear - 1) {
    reasons.push(`Recent (${paper.year})`);
  }
  return reasons.slice(0, 4);
}

function compareFallback(a, b) {
  return String(a?.targetPaper?.paperId || "").localeCompare(String(b?.targetPaper?.paperId || ""));
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}
