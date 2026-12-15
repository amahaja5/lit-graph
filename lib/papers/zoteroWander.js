import { ProxyHttpError } from "../shared/errors.js";
import { zoteroMode } from "../auth/zoteroOAuth.js";

const BATCH_RESOLVE_FIELDS = "paperId,title,authors,year,citationCount,s2FieldsOfStudy,externalIds";
const SHELF_PAPER_FIELDS = "paperId,title,authors,year,tldr,citationCount,influentialCitationCount,referenceCount,url,venue,s2FieldsOfStudy,publicationTypes";
const CITATION_SHELF_FIELDS = "isInfluential,intents,contexts,title,authors,year,citationCount,influentialCitationCount,referenceCount,url,venue,s2FieldsOfStudy,publicationTypes";
const NON_PAPER_TYPES = new Set(["attachment", "note", "annotation"]);

export function extractZoteroIdentifier(item) {
  const data = item?.data;
  if (!data || NON_PAPER_TYPES.has(data.itemType)) return null;

  const extra = String(data.extra || "");
  const s2Match = extra.match(/Groundwork-S2:\s*([a-f0-9]{40})/i);
  if (s2Match) return s2Match[1];

  const rawDoi = String(data.DOI || "").trim() || (extra.match(/(?:^|\n)\s*DOI:\s*([^\s]+)/i)?.[1] || "").trim();
  const cleanDoi = rawDoi.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "").replace(/^doi:\s*/i, "").trim();
  if (/^10\.\d{4,9}\/\S+$/i.test(cleanDoi)) {
    return `DOI:${cleanDoi}`;
  }

  const arxivSources = [data.archiveID, data.url, extra].filter(Boolean).join(" ");
  const arxivMatch = arxivSources.match(/(?:arXiv[:/]|arxiv\.org\/(?:abs|pdf)\/)(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})/i);
  if (arxivMatch) {
    return `ARXIV:${arxivMatch[1].replace(/v\d+$/i, "")}`;
  }

  return null;
}

export function pickDistantPair(resolvedItems, { rng = Math.random } = {}) {
  if (resolvedItems.length < 2) return null;
  let bestPair = null;
  let bestScore = -1;

  for (let i = 0; i < resolvedItems.length; i += 1) {
    for (let j = i + 1; j < resolvedItems.length; j += 1) {
      const a = resolvedItems[i];
      const b = resolvedItems[j];
      if (a.paperId === b.paperId) continue;

      let distance = 0;
      const colA = new Set(a.collectionNames || []);
      const colB = new Set(b.collectionNames || []);
      if (colA.size && colB.size && ![...colA].some((c) => colB.has(c))) distance += 3.0;

      const fieldsA = new Set((a.fieldsOfStudy || []).map((f) => f.toLowerCase()));
      const fieldsB = new Set((b.fieldsOfStudy || []).map((f) => f.toLowerCase()));
      if (fieldsA.size && fieldsB.size && ![...fieldsA].some((f) => fieldsB.has(f))) distance += 2.5;

      const yearGap = Math.abs((a.year || 2020) - (b.year || 2020));
      distance += Math.min(1.5, yearGap / 6);
      // Small jitter so Shuffle explores different cross-aisle combinations.
      distance += rng() * 1.4;

      if (distance > bestScore) {
        bestScore = distance;
        bestPair = [a, b];
      }
    }
  }
  return bestPair;
}

export function selectAuthorBSides(authorPapers, { excludeIds = new Set(), maxItems = 3, rng = Math.random } = {}) {
  const candidates = (Array.isArray(authorPapers) ? authorPapers : []).filter(
    (p) => p?.paperId && p.title && !excludeIds.has(p.paperId),
  );
  if (!candidates.length) return [];

  // Sort by citations descending and skip the author's dominant "Crime and Punishment" hits
  // so we surface overlooked, punchy, or newer B-sides ("The Gambler").
  const sorted = [...candidates].sort((a, b) => (Number(b.citationCount) || 0) - (Number(a.citationCount) || 0));
  const skipHead = sorted.length >= 6 ? Math.min(4, Math.max(2, Math.floor(sorted.length * 0.25))) : sorted.length >= 4 ? 1 : 0;
  const bSidePool = sorted.slice(skipHead);

  const scored = bSidePool.map((paper) => {
    const refs = Number(paper.referenceCount) || 0;
    const cites = Number(paper.citationCount) || 0;
    const hasTldr = Boolean(paper.tldr?.text || paper.tldr);
    const conciseBonus = refs > 0 && refs <= 55 ? 0.35 : 0.1;
    const midCitationsBonus = cites >= 3 && cites <= 300 ? 0.3 : 0.1;
    const tldrBonus = hasTldr ? 0.2 : 0;
    const jitter = rng() * 0.35;
    return { paper, score: conciseBonus + midCitationsBonus + tldrBonus + jitter };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, maxItems).map((s) => s.paper);
}

export function formatShelfPaper(rawPaper, { provenance, badge }) {
  const authors = Array.isArray(rawPaper?.authors)
    ? rawPaper.authors.slice(0, 4).map((a) => ({ authorId: a.authorId ?? null, name: a.name || "Unknown" }))
    : [];
  const tldr = typeof rawPaper?.tldr === "string"
    ? rawPaper.tldr.trim() || null
    : typeof rawPaper?.tldr?.text === "string"
      ? rawPaper.tldr.text.trim() || null
      : null;
  const fields = Array.isArray(rawPaper?.s2FieldsOfStudy)
    ? [...new Set(rawPaper.s2FieldsOfStudy.map((f) => (typeof f === "string" ? f : f?.category)).filter(Boolean))]
    : [];
  return {
    paperId: rawPaper.paperId,
    title: rawPaper.title || "Untitled paper",
    year: Number.isInteger(rawPaper.year) ? rawPaper.year : null,
    venue: typeof rawPaper.venue === "string" && rawPaper.venue.trim() ? rawPaper.venue.trim() : null,
    authors,
    citationCount: Number(rawPaper.citationCount) || 0,
    referenceCount: Number(rawPaper.referenceCount) || 0,
    tldr,
    url: typeof rawPaper.url === "string" ? rawPaper.url : null,
    fieldsOfStudy: fields.slice(0, 3),
    badge,
    provenance,
  };
}

export async function generateZoteroShelves({
  s2Client,
  session = null,
  env = process.env,
  fetchImpl = globalThis.fetch,
  nowYear = new Date().getUTCFullYear(),
  rng = Math.random,
} = {}) {
  const mode = session ? "oauth" : zoteroMode(env);
  const local = mode === "local";
  const groupId = local ? env.ZOTERO_GROUP_ID : "";
  const base = local ? "http://127.0.0.1:23119/api" : "https://api.zotero.org";
  const library = groupId ? `groups/${groupId}` : `users/${local ? "0" : session?.userId || ""}`;

  if (!local && (!session?.apiKey || !session?.userId)) {
    throw new ProxyHttpError({
      code: "zotero_signin_required",
      status: 401,
      message: "Sign in with Zotero to wander shelves from your library.",
    });
  }

  async function zoteroGet(route, query = {}) {
    const url = new URL(`${base}/${library}/${route}`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
    let response;
    try {
      response = await fetchImpl(url, {
        redirect: "error",
        headers: {
          "Zotero-API-Version": "3",
          ...(!local && session?.apiKey ? { "Zotero-API-Key": session.apiKey } : {}),
        },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new ProxyHttpError({
        code: "zotero_unreachable",
        status: 502,
        message: local
          ? "Could not reach Zotero Desktop locally. Open Zotero with local API access enabled, or sign in with Zotero."
          : "Could not reach your Zotero library right now. Please try again.",
      });
    }
    if (!response.ok) {
      throw new ProxyHttpError({
        code: "zotero_read_failed",
        status: response.status === 401 || response.status === 403 ? 401 : 502,
        message: `Zotero returned ${response.status}. Reconnect your Zotero account or check local Zotero access.`,
      });
    }
    const data = await response.json();
    return Array.isArray(data) ? data : [];
  }

  // Request-scoped read of newest + oldest library slices & collection names (never cached across users).
  const [recentRaw, oldestRaw, collectionsRaw] = await Promise.all([
    zoteroGet("items/top", { format: "json", limit: 45, sort: "dateAdded", direction: "desc" }),
    zoteroGet("items/top", { format: "json", limit: 45, sort: "dateAdded", direction: "asc" }),
    zoteroGet("collections", { format: "json", limit: 100 }).catch(() => []),
  ]);

  const collectionByKey = new Map();
  for (const col of collectionsRaw) {
    if (col?.key && col?.data?.name) collectionByKey.set(col.key, String(col.data.name).trim());
  }

  const byZoteroKey = new Map();
  for (const item of [...recentRaw, ...oldestRaw]) {
    if (!item?.key || NON_PAPER_TYPES.has(item?.data?.itemType)) continue;
    if (!byZoteroKey.has(item.key)) byZoteroKey.set(item.key, item);
  }
  const allItems = [...byZoteroKey.values()];

  const withIdentifiers = [];
  const idToZotero = new Map();
  for (const item of allItems) {
    const extId = extractZoteroIdentifier(item);
    if (!extId || idToZotero.has(extId)) continue;
    idToZotero.set(extId, item);
    withIdentifiers.push(extId);
    if (withIdentifiers.length >= 40) break;
  }

  const resolved = [];
  const ownedPaperIds = new Set();

  if (withIdentifiers.length > 0) {
    const batchRows = await s2Client.getPapersBatch(withIdentifiers, { fields: BATCH_RESOLVE_FIELDS });
    for (let i = 0; i < withIdentifiers.length; i += 1) {
      const s2Row = Array.isArray(batchRows) ? batchRows[i] : null;
      if (!s2Row?.paperId || ownedPaperIds.has(s2Row.paperId)) continue;
      ownedPaperIds.add(s2Row.paperId);
      const zItem = idToZotero.get(withIdentifiers[i]);
      const colNames = (Array.isArray(zItem?.data?.collections) ? zItem.data.collections : [])
        .map((k) => collectionByKey.get(k))
        .filter(Boolean);
      const fieldsOfStudy = Array.isArray(s2Row.s2FieldsOfStudy)
        ? [...new Set(s2Row.s2FieldsOfStudy.map((f) => (typeof f === "string" ? f : f?.category)).filter(Boolean))]
        : [];
      resolved.push({
        paperId: s2Row.paperId,
        title: s2Row.title || zItem?.data?.title || "Untitled",
        year: Number.isInteger(s2Row.year) ? s2Row.year : null,
        citationCount: Number(s2Row.citationCount) || 0,
        authors: Array.isArray(s2Row.authors) ? s2Row.authors : [],
        fieldsOfStudy,
        collectionNames: colNames,
        dateAdded: String(zItem?.data?.dateAdded || ""),
      });
    }
  }

  // Fallback for Zotero libraries without DOIs/arXiv IDs: resolve up to 2 titles via searchPaperMatch.
  if (resolved.length < 2) {
    for (const item of allItems) {
      if (resolved.length >= 3) break;
      const title = String(item?.data?.title || "").trim();
      if (title.length < 12) continue;
      try {
        const match = await s2Client.searchPaperMatch(title, { fields: BATCH_RESOLVE_FIELDS });
        const row = Array.isArray(match?.data) ? match.data[0] : match;
        if (!row?.paperId || ownedPaperIds.has(row.paperId)) continue;
        ownedPaperIds.add(row.paperId);
        resolved.push({
          paperId: row.paperId,
          title: row.title || title,
          year: Number.isInteger(row.year) ? row.year : null,
          citationCount: Number(row.citationCount) || 0,
          authors: Array.isArray(row.authors) ? row.authors : [],
          fieldsOfStudy: Array.isArray(row.s2FieldsOfStudy)
            ? [...new Set(row.s2FieldsOfStudy.map((f) => (typeof f === "string" ? f : f?.category)).filter(Boolean))]
            : [],
          collectionNames: (Array.isArray(item?.data?.collections) ? item.data.collections : [])
            .map((k) => collectionByKey.get(k))
            .filter(Boolean),
          dateAdded: String(item?.data?.dateAdded || ""),
        });
      } catch { /* Skip unresolved titles cleanly */ }
    }
  }

  if (!resolved.length) {
    return {
      sampledLibraryCount: allItems.length,
      resolvedCount: 0,
      shelves: [],
    };
  }

  const shelves = [];
  const usedAcrossShelves = new Set(ownedPaperIds);

  // 1. Author B-Sides ("The Gambler" shelf)
  const authorCandidates = resolved.filter((r) => r.authors.some((a) => a?.authorId));
  if (authorCandidates.length) {
    const anchor = authorCandidates[Math.floor(rng() * authorCandidates.length)];
    const validAuthors = anchor.authors.filter((a) => a?.authorId);
    const chosenAuthor = validAuthors[Math.floor(rng() * Math.min(2, validAuthors.length))];
    try {
      const resp = await s2Client.getAuthorPapers(chosenAuthor.authorId, {
        fields: SHELF_PAPER_FIELDS,
        limit: 45,
      });
      const bSides = selectAuthorBSides(resp?.data || [], {
        excludeIds: usedAcrossShelves,
        maxItems: 3,
        rng,
      });
      if (bSides.length) {
        bSides.forEach((p) => usedAcrossShelves.add(p.paperId));
        shelves.push({
          id: "author_bsides",
          title: "Author B-Sides",
          subtitle: `Overlooked works by ${chosenAuthor.name} (skipping their top-cited hits)`,
          items: bSides.map((p) =>
            formatShelfPaper(p, {
              badge: "Author B-side",
              provenance: `Same author as "${truncate(anchor.title, 44)}" in your Zotero`,
            }),
          ),
        });
      }
    } catch { /* Non-fatal: continue building remaining shelves */ }
  }

  // 2. Cross-Aisle Endcap (2 distant Zotero items -> S2 Recommendations intersection)
  const distantPair = pickDistantPair(resolved, { rng });
  if (distantPair) {
    const [a, b] = distantPair;
    try {
      const recs = await s2Client.getRecommendations(
        { positivePaperIds: [a.paperId, b.paperId], negativePaperIds: [] },
        { fields: SHELF_PAPER_FIELDS, limit: 20 },
      );
      const fresh = (Array.isArray(recs?.recommendedPapers) ? recs.recommendedPapers : [])
        .filter((p) => p?.paperId && p.title && !usedAcrossShelves.has(p.paperId))
        .slice(0, 3);
      if (fresh.length) {
        fresh.forEach((p) => usedAcrossShelves.add(p.paperId));
        const labelA = a.collectionNames[0] || truncate(a.title, 28);
        const labelB = b.collectionNames[0] || truncate(b.title, 28);
        shelves.push({
          id: "cross_aisle",
          title: "Cross-Aisle Endcap",
          subtitle: `Where "${labelA}" and "${labelB}" in your library intersect`,
          items: fresh.map((p) =>
            formatShelfPaper(p, {
              badge: "Cross-aisle",
              provenance: `Bridges "${truncate(a.title, 28)}" & "${truncate(b.title, 28)}"`,
            }),
          ),
        });
      }
    } catch { /* Non-fatal */ }
  }

  // 3. Dusty Corner (oldest-saved Zotero item -> fresh 2024-2026 citations reviving it)
  const oldestPool = [...resolved]
    .sort((a, b) => a.dateAdded.localeCompare(b.dateAdded))
    .slice(0, Math.min(6, resolved.length));
  if (oldestPool.length) {
    const dusty = oldestPool[Math.floor(rng() * oldestPool.length)];
    const savedYear = /^\d{4}/.test(dusty.dateAdded) ? dusty.dateAdded.slice(0, 4) : null;
    try {
      const cits = await s2Client.getCitations(dusty.paperId, {
        fields: CITATION_SHELF_FIELDS,
        limit: 40,
        publicationDateOrYear: `${nowYear - 2}:${nowYear}`,
      });
      const rows = (Array.isArray(cits?.data) ? cits.data : [])
        .filter((row) => row?.citingPaper?.paperId && row.citingPaper.title && !usedAcrossShelves.has(row.citingPaper.paperId))
        .map((row) => {
          const intents = Array.isArray(row.intents) ? row.intents.map((i) => String(i).toLowerCase()) : [];
          const refs = Number(row.citingPaper.referenceCount) || 0;
          const score =
            (row.isInfluential ? 0.35 : 0) +
            (intents.includes("methodology") || intents.includes("result") ? 0.35 : 0.1) +
            (refs > 0 && refs <= 55 ? 0.25 : 0.05) +
            rng() * 0.25;
          return { row, score };
        })
        .sort((x, y) => y.score - x.score)
        .slice(0, 3);

      if (rows.length) {
        rows.forEach(({ row }) => usedAcrossShelves.add(row.citingPaper.paperId));
        shelves.push({
          id: "dusty_corner",
          title: "Dusty Corner",
          subtitle: `Recent papers reviving "${truncate(dusty.title, 44)}"${savedYear ? ` (saved in ${savedYear})` : ""}`,
          items: rows.map(({ row }) =>
            formatShelfPaper(row.citingPaper, {
              badge: row.citingPaper.year ? `Revived ${row.citingPaper.year}` : "Revived",
              provenance: `Cites "${truncate(dusty.title, 38)}"${savedYear ? ` (saved ${savedYear})` : ""}`,
            }),
          ),
        });
      }
    } catch { /* Non-fatal */ }
  }

  return {
    sampledLibraryCount: allItems.length,
    resolvedCount: resolved.length,
    shelves,
  };
}

function truncate(text, max) {
  const s = String(text || "").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}
