export const SEED_FIELDS = [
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

export const BIBTEX_FIELDS = [
  "title",
  "authors",
  "year",
  "citationStyles",
].join(",");

export const IDENTIFIER_FIELDS = [
  "title",
  "paperId",
  "url",
  "externalIds",
].join(",");

export const CITATION_FIELDS = [
  "isInfluential",
  "intents",
  "contexts",
  // For /citations and /references, paper fields are requested flat and returned
  // nested under citingPaper/citedPaper by the API. Abstract is omitted here so
  // 500-row expansion fetches stay fast; abstracts hydrate lazily on click.
  "title",
  "authors",
  "year",
  "publicationDate",
  "citationCount",
  "influentialCitationCount",
  "referenceCount",
  "url",
  "venue",
  "s2FieldsOfStudy",
  "publicationTypes",
].join(",");

export const REFERENCE_FIELDS = CITATION_FIELDS;

export const DEFAULT_EXPANSION_LIMIT = 500;

export class ApiError extends Error {
  constructor(message, { code = "api_error", status, retryAfterSeconds } = {}) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function createApiClient({ baseUrl = "" } = {}) {
  const client = {
    async fetchPaper(paperId) {
      return requestJson(buildUrl(`${baseUrl}/api/paper/${encodePathParam(paperId)}`, {
        fields: SEED_FIELDS,
      }));
    },

    async fetchPaperBibtex(paperId) {
      return requestJson(buildUrl(`${baseUrl}/api/paper/${encodePathParam(paperId)}`, {
        fields: BIBTEX_FIELDS,
      }));
    },

    async fetchPaperIdentifiers(paperId) {
      return requestJson(buildUrl(`${baseUrl}/api/paper/${encodePathParam(paperId)}`, {
        fields: IDENTIFIER_FIELDS,
      }));
    },

    async fetchCitations(paperId, { limit = DEFAULT_EXPANSION_LIMIT, offset = 0, publicationDateOrYear = "" } = {}) {
      return requestJson(buildUrl(`${baseUrl}/api/paper/${encodePathParam(paperId)}/citations`, {
        fields: CITATION_FIELDS,
        limit,
        offset,
        publicationDateOrYear,
      }));
    },

    async fetchReferences(paperId, { limit = DEFAULT_EXPANSION_LIMIT, offset = 0 } = {}) {
      return requestJson(buildUrl(`${baseUrl}/api/paper/${encodePathParam(paperId)}/references`, {
        fields: REFERENCE_FIELDS,
        limit,
        offset,
      }));
    },

    async fetchExpansion(paperId, options) {
      const [citations, references] = await Promise.all([
        client.fetchCitations(paperId, options),
        client.fetchReferences(paperId, options),
      ]);
      return { citations, references };
    },

    async searchPapers(query, { year, publicationDateOrYear, minCitationCount, fieldsOfStudy, openAccessPdf, limit = 12, offset = 0 } = {}) {
      return requestJson(buildUrl(`${baseUrl}/api/search/papers`, {
        query,
        year,
        publicationDateOrYear,
        minCitationCount,
        fieldsOfStudy,
        openAccessPdf,
        limit,
        offset,
      }));
    },

    async autocompletePapers(query) {
      return requestJson(buildUrl(`${baseUrl}/api/search/autocomplete`, { query }));
    },

    async searchSnippets(query, { year, publicationDateOrYear, minCitationCount, fieldsOfStudy, paperIds, limit = 15 } = {}) {
      return requestJson(buildUrl(`${baseUrl}/api/search/snippets`, {
        query,
        year,
        publicationDateOrYear,
        minCitationCount,
        fieldsOfStudy,
        paperIds,
        limit,
      }));
    },

    async fetchEmbeddings(paperIds) {
      return requestJson(`${baseUrl}/api/search/embeddings`, {
        method: "POST",
        body: { paperIds },
      });
    },

    async fetchRadioRecommendations({ positivePaperIds, negativePaperIds = [], limit = 25 } = {}) {
      return requestJson(`${baseUrl}/api/search/radio`, {
        method: "POST",
        body: { positivePaperIds, negativePaperIds, limit },
      });
    },

    async classifyStances({ seedTitle, seedAbstract = "", candidates = [] } = {}) {
      return requestJson(`${baseUrl}/api/search/stances`, {
        method: "POST",
        body: { seedTitle, seedAbstract, candidates },
      });
    },

    async wanderZoteroShelves() {
      return requestJson(`${baseUrl}/api/search/wander`, {
        method: "POST",
        body: {},
      });
    },

    async discoverByDescriptor(query, overrides = {}) {
      return requestJson(`${baseUrl}/api/search/discover`, {
        method: "POST",
        body: { query, overrides },
      });
    },
  };
  return client;
}

function buildUrl(pathname, query = {}) {
  const url = new URL(pathname, window.location.origin);
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    url.searchParams.set(key, String(value));
  }
  return `${url.pathname}${url.search}`;
}

function encodePathParam(value) {
  return encodeURIComponent(String(value).trim());
}

async function requestJson(url, { method = "GET", body = undefined } = {}) {
  const headers = {
    accept: "application/json",
  };
  const init = {
    method,
    headers,
  };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }

  const response = await fetch(url, init);

  const text = await response.text();
  let data;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new ApiError("Server returned invalid JSON", { status: response.status });
    }
  } else {
    data = null;
  }

  if (!response.ok) {
    const errorBody = data?.error;
    throw new ApiError(
      errorBody?.message || `Request failed with status ${response.status}`,
      {
        code: errorBody?.code || "api_error",
        status: response.status,
        retryAfterSeconds: errorBody?.retryAfterSeconds,
      },
    );
  }

  return data;
}
