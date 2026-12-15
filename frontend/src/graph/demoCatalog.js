export const DEMO_PAPERS = Object.freeze([
  Object.freeze({
    key: "arxiv",
    badge: "arXiv",
    seedInput: "ARXIV:1706.03762",
    title: "Attention Is All You Need",
    subtitle: "Vaswani et al., 2017 · Machine Learning",
    snapshotPath: "/demo/arxiv-1706-03762.json",
  }),
  Object.freeze({
    key: "nber",
    badge: "NBER",
    seedInput: "NBER:w31161",
    title: "Generative AI at Work",
    subtitle: "Brynjolfsson, Li & Raymond, 2023 · Economics",
    snapshotPath: "/demo/nber-w31161.json",
  }),
  Object.freeze({
    key: "pmid",
    badge: "PMID",
    seedInput: "PMID:34265844",
    title: "Highly accurate protein structure prediction with AlphaFold",
    subtitle: "Jumper et al., 2021 · Structural Biology",
    snapshotPath: "/demo/pmid-34265844.json",
  }),
]);

export const DEFAULT_DEMO_KEY = DEMO_PAPERS[0].key;

export function findDemoPaper(keyOrSeed) {
  const needle = String(keyOrSeed || "").trim().toLowerCase();
  if (!needle) return DEMO_PAPERS[0];
  return (
    DEMO_PAPERS.find(
      (entry) =>
        entry.key === needle ||
        entry.seedInput.toLowerCase() === needle,
    ) || DEMO_PAPERS[0]
  );
}

/**
 * Determine whether the Explore workspace should run in static public demo mode.
 * - Explicit `?demo=1` or `?demo=true` always enables demo mode (useful for local preview).
 * - Local dev (`appLogin === false`) defaults to unlocked live mode.
 * - Hosted deployments (`appLogin === true`) use demo mode until an allowlisted Zotero user signs in.
 * - Missing/failed auth status fails closed into demo mode.
 */
export function isDemoMode(status, { search = "" } = {}) {
  const params = new URLSearchParams(search);
  const forced = params.get("demo");
  if (forced === "1" || forced === "true") {
    return true;
  }
  if (!status) {
    return true;
  }
  return Boolean(status.appLogin) && !status.connected;
}

export function hasPrebakedExpansion(snapshot, paperId) {
  return Boolean(getPrebakedExpansion(snapshot, paperId));
}

export function getPrebakedExpansion(snapshot, paperId) {
  if (!snapshot || !paperId) return null;
  if (snapshot.paper?.paperId === paperId) {
    return {
      citations: snapshot.citations || { offset: 0, data: [] },
      references: snapshot.references || { offset: 0, data: [] },
    };
  }
  const nested = snapshot.expansions?.[paperId];
  if (!nested) return null;
  return {
    citations: nested.citations || { offset: 0, data: [] },
    references: nested.references || { offset: 0, data: [] },
  };
}

export function createDemoClient({ fetchImpl = globalThis.fetch } = {}) {
  const cache = new Map();

  async function loadDemo(keyOrSeed = DEFAULT_DEMO_KEY) {
    const entry = findDemoPaper(keyOrSeed);
    if (!cache.has(entry.key)) {
      const pending = (async () => {
        const response = await fetchImpl(entry.snapshotPath, {
          headers: { Accept: "application/json" },
        });
        if (!response.ok) {
          throw new Error(`Could not load demo snapshot (${response.status}).`);
        }
        const snapshot = await response.json();
        if (!snapshot?.paper?.paperId) {
          throw new Error("Preloaded demo snapshot is missing seed paper metadata.");
        }
        return snapshot;
      })();
      cache.set(entry.key, pending);
      pending.catch(() => cache.delete(entry.key));
    }

    const snapshot = await cache.get(entry.key);
    return { entry, snapshot };
  }

  return { loadDemo };
}
