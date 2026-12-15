export function normalizeAuthors(authors) {
  if (!Array.isArray(authors)) return [];
  return authors
    .filter((author) => author && typeof author === "object")
    .map((author) => ({
      authorId: author.authorId ?? null,
      name: typeof author.name === "string" && author.name.trim() ? author.name.trim() : "Unknown author",
    }));
}

export function formatAuthorNames(authors, { max = 8 } = {}) {
  const list = normalizeAuthors(authors).map((a) => a.name);
  if (!list.length) return "Authors unavailable";
  if (list.length <= max) return list.join(", ");
  return `${list.slice(0, max).join(", ")} +${list.length - max} more`;
}

export function normalizePaperRecord(paper) {
  if (!paper || typeof paper !== "object") return null;
  const paperId = asStringOrNull(paper.paperId);
  if (!paperId) return null;

  return {
    id: paperId,
    paperId,
    title: asStringOrFallback(paper.title, "Untitled paper"),
    year: asIntOrNull(paper.year),
    publicationDate: asStringOrNull(paper.publicationDate),
    abstract: asStringOrNull(paper.abstract),
    tldr: extractTldr(paper.tldr),
    authors: normalizeAuthors(paper.authors),
    citationCount: asIntOrZero(paper.citationCount),
    influentialCitationCount: asIntOrZero(paper.influentialCitationCount),
    referenceCount: asIntOrZero(paper.referenceCount),
    url: asStringOrNull(paper.url),
    venue: asStringOrNull(paper.venue),
    fieldsOfStudy: normalizeFieldsOfStudy(paper.s2FieldsOfStudy, paper.fieldsOfStudy),
    publicationTypes: normalizeStringList(paper.publicationTypes),
    externalIds: paper.externalIds && typeof paper.externalIds === "object" ? paper.externalIds : null,
    state: "unexplored",
    isRoot: false,
    isSelected: false,
    isInReviewCart: false,
    errorMessage: null,
  };
}

export function toPaperNode(paper, overrides = {}) {
  const normalized = normalizePaperRecord(paper);
  if (!normalized) return null;
  return { ...normalized, ...overrides };
}

export function normalizeCitationBatch(sourcePaperId, batch) {
  return normalizeExpansionBatch({
    relation: "citation",
    sourcePaperId,
    batch,
    nestedKey: "citingPaper",
  });
}

export function normalizeReferenceBatch(sourcePaperId, batch) {
  return normalizeExpansionBatch({
    relation: "reference",
    sourcePaperId,
    batch,
    nestedKey: "citedPaper",
  });
}

export function normalizeRadioBatch(sourcePaperId, response) {
  const rows = Array.isArray(response?.recommendedPapers)
    ? response.recommendedPapers
    : Array.isArray(response?.data)
      ? response.data
      : [];
  const candidates = [];
  const seen = new Set();

  for (const raw of rows) {
    const targetPaper = normalizePaperRecord(raw);
    if (!targetPaper || targetPaper.paperId === sourcePaperId || seen.has(targetPaper.paperId)) continue;
    seen.add(targetPaper.paperId);
    candidates.push({
      relation: "related",
      sourcePaperId,
      targetPaper,
      isInfluential: false,
      intents: [],
      contexts: [],
    });
  }

  return { candidates };
}

export function candidateToPaperNode(candidate) {
  if (!candidate?.targetPaper) return null;
  return { ...candidate.targetPaper };
}

export function candidateToGraphLink(candidate) {
  if (!candidate?.sourcePaperId || !candidate?.targetPaper?.paperId) return null;

  let source;
  let target;
  if (candidate.relation === "citation") {
    source = candidate.targetPaper.paperId;
    target = candidate.sourcePaperId;
  } else {
    source = candidate.sourcePaperId;
    target = candidate.targetPaper.paperId;
  }

  const id = `${source}->${target}:${candidate.relation}`;
  return {
    id,
    source,
    target,
    relation: candidate.relation,
    isInfluential: Boolean(candidate.isInfluential),
    intents: Array.isArray(candidate.intents) ? candidate.intents : [],
    contextsCount: Array.isArray(candidate.contexts) ? candidate.contexts.length : 0,
  };
}

function normalizeExpansionBatch({ relation, sourcePaperId, batch, nestedKey }) {
  const data = Array.isArray(batch?.data) ? batch.data : [];
  const candidates = [];

  for (const item of data) {
    const nestedPaper = normalizePaperRecord(item?.[nestedKey]);
    if (!nestedPaper) continue;

    candidates.push({
      relation,
      sourcePaperId,
      targetPaper: nestedPaper,
      isInfluential: Boolean(item?.isInfluential),
      intents: normalizeStringList(item?.intents),
      contexts: Array.isArray(item?.contexts) ? item.contexts.filter((c) => typeof c === "string") : [],
    });
  }

  return {
    candidates,
    offset: asIntOrZero(batch?.offset),
    next: asIntOrNull(batch?.next),
    truncated: batch?.next != null,
  };
}

function extractTldr(raw) {
  if (typeof raw === "string") return asStringOrNull(raw);
  if (raw && typeof raw === "object") return asStringOrNull(raw.text);
  return null;
}

function normalizeFieldsOfStudy(s2Fields, legacyFields) {
  const out = [];
  const seen = new Set();
  const push = (val) => {
    const text = asStringOrNull(val);
    if (!text) return;
    const key = text.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(text);
  };
  if (Array.isArray(s2Fields)) {
    for (const item of s2Fields) {
      if (typeof item === "string") push(item);
      else if (item && typeof item === "object") push(item.category);
    }
  }
  if (Array.isArray(legacyFields)) {
    for (const item of legacyFields) push(item);
  }
  return out;
}

function normalizeStringList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const text = asStringOrNull(item);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

function asStringOrNull(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asStringOrFallback(value, fallback) {
  return asStringOrNull(value) ?? fallback;
}

function asIntOrNull(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const num = Number(value);
  return Number.isInteger(num) ? num : null;
}

function asIntOrZero(value) {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.floor(num) : 0;
}
