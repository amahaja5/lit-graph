import { XMLParser } from "fast-xml-parser";
import { parseResearchDescriptor } from "./ontologyParser.js";

const S2_DISCOVER_FIELDS = [
  "paperId",
  "title",
  "authors",
  "year",
  "publicationDate",
  "abstract",
  "tldr",
  "citationCount",
  "influentialCitationCount",
  "referenceCount",
  "url",
  "venue",
  "s2FieldsOfStudy",
  "publicationTypes",
  "externalIds",
].join(",");

const THEORY_CUES = [
  /\bequilibrium\b/i,
  /\btheorem\b/i,
  /\bproposition\b/i,
  /\baxiomatic\b/i,
  /\bmechanism design\b/i,
  /\btheoretical\b/i,
  /\bformal model\b/i,
  /\bgame[- ]theoretic\b/i,
  /\bcharacteriz(?:e|ation)\b/i,
  /\bprice of anarchy\b/i,
  /\bexistence\b.*\buniqueness\b/i,
  /\boptimal\b.*\bmechanism\b/i,
];

const EMPIRICAL_CUES = [
  /\brandomized\b/i,
  /\bfield experiment\b/i,
  /\bpanel data\b/i,
  /\bdataset\b/i,
  /\bregression\b/i,
  /\bclinical trial\b/i,
  /\bcohort\b/i,
  /\bobservations?\b/i,
  /\bempirical(?:ly)?\b/i,
  /\bwe measure\b|\bwe evaluate\b/i,
];

const SURVEY_CUES = [
  /\ba survey\b/i,
  /\bsurvey of\b/i,
  /\bsystematic review\b/i,
  /\bliterature review\b/i,
  /\bmeta-?analysis\b/i,
  /\boverview of\b/i,
];

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
});

export function parseArxivAtomFeed(xmlText, categoryHint = "") {
  if (typeof xmlText !== "string" || !xmlText.trim()) return [];
  let parsed;
  try {
    parsed = xmlParser.parse(xmlText);
  } catch {
    return [];
  }
  const rawEntries = parsed?.feed?.entry;
  const entries = Array.isArray(rawEntries) ? rawEntries : rawEntries ? [rawEntries] : [];
  const results = [];

  for (const entry of entries) {
    const idUrl = String(entry?.id || "").trim();
    const match = idUrl.match(/arxiv\.org\/abs\/([^?\s]+)/i);
    if (!match) continue;
    const arxivId = match[1].replace(/v\d+$/i, "");
    const title = String(entry?.title || "").replace(/\s+/g, " ").trim();
    if (!title) continue;

    const summary = String(entry?.summary || "").replace(/\s+/g, " ").trim() || null;
    const published = String(entry?.published || "");
    const yearMatch = published.match(/^(\d{4})/);
    const year = yearMatch ? Number(yearMatch[1]) : null;

    const rawAuthors = entry?.author;
    const authorList = Array.isArray(rawAuthors) ? rawAuthors : rawAuthors ? [rawAuthors] : [];
    const authors = authorList
      .map((a) => ({ authorId: null, name: String(a?.name || "").trim() }))
      .filter((a) => a.name)
      .slice(0, 8);

    const rawCats = entry?.category;
    const catList = Array.isArray(rawCats) ? rawCats : rawCats ? [rawCats] : [];
    const primaryCat = catList[0]?.["@_term"] || categoryHint || "arXiv";

    results.push({
      paperId: `ARXIV:${arxivId}`,
      title,
      year,
      publicationDate: published.slice(0, 10) || null,
      abstract: summary,
      tldr: summary ? truncateSentence(summary, 200) : null,
      authors,
      citationCount: 0,
      influentialCitationCount: 0,
      referenceCount: 0,
      url: `https://arxiv.org/abs/${arxivId}`,
      venue: `arXiv (${primaryCat})`,
      fieldsOfStudy: [primaryCat],
      publicationTypes: ["Preprint"],
      externalIds: { ArXiv: arxivId },
      sourceBadge: `arXiv · ${primaryCat}`,
    });
  }
  return results;
}

async function queryArxivOntology({ categories, coreQuery, yearRange, fetchImpl = globalThis.fetch, limit = 10 }) {
  if (!categories.length) return [];
  const catExpr = categories.map((c) => `cat:${c}`).join(" OR ");
  const words = String(coreQuery || "")
    .replace(/[^a-zA-Z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3)
    .slice(0, 5);
  const textExpr = words.length ? words.map((w) => `all:${w}`).join(" AND ") : "";
  const searchQuery = textExpr ? `(${catExpr}) AND (${textExpr})` : `(${catExpr})`;

  const url = new URL("https://export.arxiv.org/api/query");
  url.searchParams.set("search_query", searchQuery);
  url.searchParams.set("start", "0");
  url.searchParams.set("max_results", String(limit));
  url.searchParams.set("sortBy", yearRange?.minYear >= new Date().getUTCFullYear() - 3 ? "submittedDate" : "relevance");
  url.searchParams.set("sortOrder", "descending");

  const response = await fetchImpl(url, {
    redirect: "error",
    headers: { Accept: "application/atom+xml, application/xml, text/xml" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return [];
  const xml = await response.text();
  let items = parseArxivAtomFeed(xml, categories[0]);
  if (yearRange) {
    items = items.filter((item) => {
      if (!Number.isInteger(item.year)) return true;
      if (yearRange.minYear != null && item.year < yearRange.minYear) return false;
      if (yearRange.maxYear != null && item.year > yearRange.maxYear) return false;
      return true;
    });
  }
  return items;
}

async function queryPubmedOntology({ coreQuery, yearRange, fetchImpl = globalThis.fetch, limit = 8 }) {
  const termParts = [String(coreQuery || "").trim()];
  if (yearRange?.minYear || yearRange?.maxYear) {
    const start = yearRange.minYear || 1950;
    const end = yearRange.maxYear || new Date().getUTCFullYear();
    termParts.push(`${start}:${end}[dp]`);
  }
  const term = termParts.filter(Boolean).join(" AND ");
  if (!term) return [];

  const searchUrl = new URL("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi");
  searchUrl.searchParams.set("db", "pubmed");
  searchUrl.searchParams.set("retmode", "json");
  searchUrl.searchParams.set("sort", "relevance");
  searchUrl.searchParams.set("retmax", String(limit));
  searchUrl.searchParams.set("term", term);

  const searchRes = await fetchImpl(searchUrl, {
    redirect: "error",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!searchRes.ok) return [];
  const searchJson = await searchRes.json();
  const ids = Array.isArray(searchJson?.esearchresult?.idlist) ? searchJson.esearchresult.idlist.slice(0, limit) : [];
  if (!ids.length) return [];

  const sumUrl = new URL("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi");
  sumUrl.searchParams.set("db", "pubmed");
  sumUrl.searchParams.set("retmode", "json");
  sumUrl.searchParams.set("id", ids.join(","));

  const sumRes = await fetchImpl(sumUrl, {
    redirect: "error",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!sumRes.ok) return [];
  const sumJson = await sumRes.json();
  const resultMap = sumJson?.result || {};
  const out = [];

  for (const pmid of ids) {
    const rec = resultMap[pmid];
    if (!rec?.title) continue;
    const yearMatch = String(rec.pubdate || "").match(/\b(19\d{2}|20\d{2})\b/);
    const authors = (Array.isArray(rec.authors) ? rec.authors : [])
      .map((a) => ({ authorId: null, name: String(a?.name || "").trim() }))
      .filter((a) => a.name)
      .slice(0, 8);
    out.push({
      paperId: `PMID:${pmid}`,
      title: String(rec.title).replace(/\.$/, "").trim(),
      year: yearMatch ? Number(yearMatch[1]) : null,
      publicationDate: null,
      abstract: null,
      tldr: null,
      authors,
      citationCount: 0,
      influentialCitationCount: 0,
      referenceCount: 0,
      url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
      venue: rec.fulljournalname || rec.source || "PubMed",
      fieldsOfStudy: ["Medicine"],
      publicationTypes: Array.isArray(rec.pubtype) ? rec.pubtype : [],
      externalIds: { PubMed: String(pmid) },
      sourceBadge: "PubMed · MeSH",
    });
  }
  return out;
}

export function scoreDiscoveredPaper(paper, { style = "any", coreQuery = "", nowYear = new Date().getUTCFullYear() } = {}) {
  const text = `${paper.title || ""} ${paper.tldr || ""} ${paper.abstract || ""}`;
  let styleScore = 0.5;
  const reasons = [];

  if (style === "theory") {
    const theoryHits = THEORY_CUES.filter((re) => re.test(text)).length;
    const empHits = EMPIRICAL_CUES.filter((re) => re.test(text)).length;
    styleScore = Math.max(0, Math.min(1, 0.35 + theoryHits * 0.22 - empHits * 0.14));
    if (theoryHits > 0) reasons.push("Theory focus");
  } else if (style === "empirical") {
    const empHits = EMPIRICAL_CUES.filter((re) => re.test(text)).length;
    styleScore = Math.max(0, Math.min(1, 0.35 + empHits * 0.24));
    if (empHits > 0) reasons.push("Empirical focus");
  } else if (style === "survey") {
    const types = (paper.publicationTypes || []).map((t) => String(t).toLowerCase());
    const hit = types.includes("review") || SURVEY_CUES.some((re) => re.test(text));
    styleScore = hit ? 1.0 : 0.25;
    if (hit) reasons.push("Survey / review");
  }

  const queryWords = String(coreQuery || "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  const lowerText = text.toLowerCase();
  const overlap = queryWords.length
    ? queryWords.filter((w) => lowerText.includes(w)).length / queryWords.length
    : 0.5;

  const citations = Math.max(0, Number(paper.citationCount) || 0);
  const age = Number.isInteger(paper.year) ? Math.max(0.5, nowYear - paper.year + 0.5) : 5;
  const velocity = Math.min(1, Math.log10(1 + (citations + 4) / (age + 0.75)) / 3.0);
  if (Number.isInteger(paper.year) && paper.year >= nowYear - 1) reasons.push(`Recent (${paper.year})`);
  if (paper.sourceBadge) reasons.unshift(paper.sourceBadge);

  const score = 0.42 * overlap + 0.36 * styleScore + 0.22 * velocity;
  return { score, reasons: reasons.slice(0, 3) };
}

export async function runOntologyDiscovery({
  query,
  overrides = {},
  s2Client,
  fetchImpl = globalThis.fetch,
  nowYear = new Date().getUTCFullYear(),
} = {}) {
  const parsed = parseResearchDescriptor(query, { nowYear });

  // Apply user chip overrides (allowing users to remove/toggle ontology facets cleanly).
  const s2Fields = Array.isArray(overrides.s2Fields) ? overrides.s2Fields.filter((s) => typeof s === "string" && s.trim()).slice(0, 3) : parsed.s2Fields;
  const arxivCodes = Array.isArray(overrides.arxivCategories)
    ? overrides.arxivCategories.filter((c) => typeof c === "string" && /^[a-z-]+\.[A-Za-z-]+$/.test(c)).slice(0, 3)
    : parsed.arxivCategories.map((c) => c.code);
  const usePubmed = typeof overrides.usePubmed === "boolean" ? overrides.usePubmed : parsed.usePubmed;
  const style = ["any", "theory", "empirical", "survey"].includes(overrides.style) ? overrides.style : parsed.style;
  const yearRange = overrides.yearRange === null
    ? null
    : overrides.yearRange && typeof overrides.yearRange === "object"
      ? {
          minYear: Number.isInteger(overrides.yearRange.minYear) ? overrides.yearRange.minYear : null,
          maxYear: Number.isInteger(overrides.yearRange.maxYear) ? overrides.yearRange.maxYear : null,
        }
      : parsed.yearRange;
  const canonicalQueries = Array.isArray(overrides.canonicalQueries) && overrides.canonicalQueries.length
    ? overrides.canonicalQueries.filter((q) => typeof q === "string" && q.trim()).slice(0, 3)
    : parsed.canonicalQueries;

  const yearParam = yearRange
    ? `${yearRange.minYear || 1950}-${yearRange.maxYear || nowYear}`
    : "";

  const collected = [];
  const seenKeys = new Set();
  const pushUnique = (paper) => {
    if (!paper?.paperId || !paper.title) return;
    const normTitle = paper.title.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 70);
    const arxivKey = paper.externalIds?.ArXiv ? `arxiv:${String(paper.externalIds.ArXiv).replace(/v\d+$/i, "").toLowerCase()}` : "";
    const pmidKey = paper.externalIds?.PubMed ? `pmid:${paper.externalIds.PubMed}` : "";
    const keys = [paper.paperId.toLowerCase(), arxivKey, pmidKey, normTitle ? `title:${normTitle}` : ""].filter(Boolean);
    if (keys.some((k) => seenKeys.has(k))) return;
    keys.forEach((k) => seenKeys.add(k));
    collected.push(paper);
  };

  // 1. Semantic Scholar searches across canonical queries (up to 2 queries to stay responsive at 1 RPS).
  for (const qText of canonicalQueries.slice(0, 2)) {
    try {
      const s2Params = {
        fields: S2_DISCOVER_FIELDS,
        limit: "14",
        offset: "0",
      };
      if (s2Fields.length) s2Params.fieldsOfStudy = s2Fields.join(",");
      if (yearParam) s2Params.year = yearParam;
      const resp = await s2Client.searchPapers(qText, s2Params);
      for (const row of Array.isArray(resp?.data) ? resp.data : []) {
        if (!row?.paperId || !row.title) continue;
        const fields = Array.isArray(row.s2FieldsOfStudy)
          ? [...new Set(row.s2FieldsOfStudy.map((f) => (typeof f === "string" ? f : f?.category)).filter(Boolean))]
          : [];
        pushUnique({
          paperId: row.paperId,
          title: row.title,
          year: Number.isInteger(row.year) ? row.year : null,
          publicationDate: row.publicationDate || null,
          abstract: row.abstract || null,
          tldr: typeof row.tldr?.text === "string" ? row.tldr.text : null,
          authors: Array.isArray(row.authors) ? row.authors.slice(0, 6).map((a) => ({ authorId: a.authorId ?? null, name: a.name || "Unknown" })) : [],
          citationCount: Number(row.citationCount) || 0,
          influentialCitationCount: Number(row.influentialCitationCount) || 0,
          referenceCount: Number(row.referenceCount) || 0,
          url: row.url || null,
          venue: row.venue || null,
          fieldsOfStudy: fields.slice(0, 3),
          publicationTypes: Array.isArray(row.publicationTypes) ? row.publicationTypes : [],
          externalIds: row.externalIds || null,
          sourceBadge: fields[0] ? `S2 · ${fields[0]}` : "Semantic Scholar",
        });
      }
    } catch { /* Continue with remaining sources */ }
  }

  // 2. Parallel source-native queries (arXiv categories & PubMed MeSH) — don't consume S2 rate limit!
  const extraTasks = [];
  if (arxivCodes.length) {
    extraTasks.push(
      queryArxivOntology({ categories: arxivCodes, coreQuery: parsed.coreQuery, yearRange, fetchImpl, limit: 8 }).catch(() => []),
    );
  }
  if (usePubmed) {
    extraTasks.push(
      queryPubmedOntology({ coreQuery: parsed.coreQuery, yearRange, fetchImpl, limit: 6 }).catch(() => []),
    );
  }
  if (extraTasks.length) {
    const extraBatches = await Promise.all(extraTasks);
    for (const batch of extraBatches) {
      for (const item of batch) pushUnique(item);
    }
  }

  const ranked = collected
    .map((paper) => {
      const { score, reasons } = scoreDiscoveredPaper(paper, { style, coreQuery: parsed.coreQuery, nowYear });
      return { ...paper, discoverScore: score, reasons };
    })
    .sort((a, b) => b.discoverScore - a.discoverScore)
    .slice(0, 24);

  return {
    plan: {
      original: parsed.original,
      coreQuery: parsed.coreQuery,
      canonicalQueries,
      s2Fields,
      arxivCategories: arxivCodes.map((code) => {
        const hit = parsed.arxivCategories.find((c) => c.code === code);
        return hit || { code, label: code };
      }),
      jelCodes: parsed.jelCodes,
      nberPrograms: parsed.nberPrograms || [],
      meshBranches: parsed.meshBranches || [],
      usePubmed,
      yearRange,
      yearLabel: yearRange ? `${yearRange.minYear || ""}–${yearRange.maxYear || ""}` : null,
      style,
    },
    results: ranked,
  };
}

function truncateSentence(text, max) {
  const s = String(text || "").trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1).trimEnd()}…`;
}
