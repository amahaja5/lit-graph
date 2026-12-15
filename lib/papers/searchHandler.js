import { requireAppAccess } from "../auth/appAccess.js";
import { createZoteroOAuth } from "../auth/zoteroOAuth.js";
import { parseObjectBody } from "../http/body.js";
import { sendError } from "../http/errors.js";
import { requestSignal } from "../http/requestSignal.js";
import { badRequest } from "../shared/errors.js";
import { fetchCompactEmbeddings } from "./embeddings.js";
import { sanitizeQuery } from "./request.js";
import { classifyCitationStances } from "./stanceClassifier.js";
import { generateZoteroShelves } from "./zoteroWander.js";
import { runOntologyDiscovery } from "./discoverService.js";

const PAPER_SEARCH_FIELDS = [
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

const RADIO_FIELDS = PAPER_SEARCH_FIELDS;

const SEARCH_QUERIES = {
  papers: new Set([
    "query",
    "year",
    "publicationDateOrYear",
    "minCitationCount",
    "fieldsOfStudy",
    "publicationTypes",
    "openAccessPdf",
    "limit",
    "offset",
  ]),
  autocomplete: new Set(["query"]),
  snippets: new Set([
    "query",
    "year",
    "publicationDateOrYear",
    "minCitationCount",
    "fieldsOfStudy",
    "paperIds",
    "limit",
  ]),
};

const ACTION_METHODS = {
  papers: "GET",
  autocomplete: "GET",
  snippets: "GET",
  embeddings: "POST",
  radio: "POST",
  stances: "POST",
  wander: "POST",
  discover: "POST",
};

function parseBoundedInt(raw, name, min, max, fallback) {
  if (raw == null || raw === "") return fallback;
  const str = String(raw).trim();
  const value = Number(str);
  if (!/^\d+$/.test(str) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw badRequest(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function parseIdArray(raw, name, { min = 0, max = 250 } = {}) {
  if (raw == null && min === 0) return [];
  if (!Array.isArray(raw)) throw badRequest(`${name} must be an array of paper IDs`);
  const ids = [...new Set(raw.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean))];
  if (ids.length < min || ids.length > max) {
    throw badRequest(`${name} must contain between ${min} and ${max} non-empty paper IDs`);
  }
  return ids;
}

function validateFilterParamLengths(q) {
  const limits = {
    year: 32,
    publicationDateOrYear: 32,
    fieldsOfStudy: 200,
    publicationTypes: 200,
    openAccessPdf: 16,
    paperIds: 2000,
  };
  for (const [key, maxLen] of Object.entries(limits)) {
    if (q[key] != null && q[key].length > maxLen) {
      throw badRequest(`${key} exceeds maximum length (${maxLen})`);
    }
  }
}

export function createSearchHandler({ client, typesafeClient, oauth, env, logger, fetchImpl, wanderImpl, discoverImpl } = {}) {
  return async (req, res, rawAction, rawQuery = req.query) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      requireAppAccess(req, { env, oauth });

      const action = typeof rawAction === "string" ? rawAction.trim() : "";
      if (!Object.hasOwn(ACTION_METHODS, action)) {
        throw badRequest(`Unknown search action: ${action || "(empty)"}`);
      }

      const expectedMethod = ACTION_METHODS[action];
      if (req.method !== expectedMethod) {
        res.setHeader("Allow", expectedMethod);
        return res.status(405).json({ error: { code: "method_not_allowed", message: "Method not allowed" } });
      }

      if (action === "papers") {
        const q = sanitizeQuery(rawQuery, SEARCH_QUERIES.papers);
        validateFilterParamLengths(q);
        const queryText = String(q.query || "").trim();
        if (!queryText || queryText.length > 300) {
          throw badRequest("query must be a non-empty string (max 300 characters)");
        }
        const limit = parseBoundedInt(q.limit, "limit", 1, 50, 12);
        const offset = parseBoundedInt(q.offset, "offset", 0, 1000, 0);
        if (q.minCitationCount != null) {
          parseBoundedInt(q.minCitationCount, "minCitationCount", 0, 10_000_000, 0);
        }
        const params = {
          ...q,
          fields: PAPER_SEARCH_FIELDS,
          limit: String(limit),
          offset: String(offset),
        };
        delete params.query;
        return res.json(await client.searchPapers(queryText, params));
      }

      if (action === "autocomplete") {
        const q = sanitizeQuery(rawQuery, SEARCH_QUERIES.autocomplete);
        const queryText = String(q.query || "").trim();
        if (queryText.length < 2 || queryText.length > 100) {
          throw badRequest("query must be between 2 and 100 characters");
        }
        return res.json(await client.autocompletePapers(queryText));
      }

      if (action === "snippets") {
        const q = sanitizeQuery(rawQuery, SEARCH_QUERIES.snippets);
        validateFilterParamLengths(q);
        const queryText = String(q.query || "").trim();
        if (!queryText || queryText.length > 300) {
          throw badRequest("query must be a non-empty string (max 300 characters)");
        }
        const limit = parseBoundedInt(q.limit, "limit", 1, 50, 15);
        if (q.minCitationCount != null) {
          parseBoundedInt(q.minCitationCount, "minCitationCount", 0, 10_000_000, 0);
        }
        const params = {
          ...q,
          limit: String(limit),
        };
        delete params.query;
        return res.json(await client.searchSnippets(queryText, params));
      }

      if (action === "wander") {
        const auth = oauth || createZoteroOAuth({ env });
        const session = auth.session(req);
        const result = await (wanderImpl || generateZoteroShelves)({
          s2Client: client,
          session,
          env,
          fetchImpl,
        });
        return res.json(result);
      }

      const body = parseObjectBody(req.body);

      if (action === "discover") {
        const queryText = typeof body.query === "string" ? body.query.trim() : "";
        if (!queryText || queryText.length > 400) {
          throw badRequest("query must be a non-empty string (max 400 characters)");
        }
        const overrides = body.overrides && typeof body.overrides === "object" && !Array.isArray(body.overrides)
          ? body.overrides
          : {};
        const result = await (discoverImpl || runOntologyDiscovery)({
          query: queryText,
          overrides,
          s2Client: client,
          fetchImpl,
        });
        return res.json(result);
      }

      if (action === "embeddings") {
        const paperIds = parseIdArray(body.paperIds, "paperIds", { min: 1, max: 250 });
        return res.json(await fetchCompactEmbeddings(client, paperIds));
      }

      if (action === "radio") {
        const positivePaperIds = parseIdArray(body.positivePaperIds, "positivePaperIds", { min: 1, max: 50 });
        const negativePaperIds = parseIdArray(body.negativePaperIds, "negativePaperIds", { min: 0, max: 50 });
        const limit = parseBoundedInt(body.limit, "limit", 1, 100, 25);
        return res.json(
          await client.getRecommendations(
            { positivePaperIds, negativePaperIds },
            { fields: RADIO_FIELDS, limit: String(limit) },
          ),
        );
      }

      if (action === "stances") {
        if (!Array.isArray(body.candidates) || body.candidates.length === 0) {
          throw badRequest("candidates must be a non-empty array");
        }
        const seed = {
          title: typeof body.seedTitle === "string" ? body.seedTitle : "",
          abstract: typeof body.seedAbstract === "string" ? body.seedAbstract : "",
        };
        const result = await classifyCitationStances({
          seed,
          candidates: body.candidates,
          client: typesafeClient,
          signal: requestSignal(req, res),
        });
        return res.json(result);
      }
    } catch (error) {
      if (!error.status || error.status >= 500) {
        logger?.error("Search request failed", { code: error.code || "internal_error" });
      }
      sendError(res, error);
    }
  };
}
