export const DISCOVER_DEMOS = Object.freeze([
  Object.freeze({
    key: "game-theory-crowding",
    badge: "Econ · CS",
    title: "Modern game theory & crowding",
    subtitle: "econ.TH · cs.GT · JEL C72, D47 · Theory",
    query: "what are good modern theory papers on game theory and crowding",
    snapshotPath: "/demo/discover-game-theory-crowding.json",
  }),
  Object.freeze({
    key: "ai-labor-productivity",
    badge: "Economics",
    title: "AI & labor productivity",
    subtitle: "econ.GN · cs.AI · JEL O3, J24 · Empirical",
    query: "recent empirical economics papers on generative ai labor productivity",
    snapshotPath: "/demo/discover-ai-labor-productivity.json",
  }),
  Object.freeze({
    key: "crispr-clinical-trials",
    badge: "Biomedicine",
    title: "CRISPR clinical trials (2022+)",
    subtitle: "PubMed · MeSH E05, E01 · q-bio.GN",
    query: "CRISPR gene editing clinical trials since 2022",
    snapshotPath: "/demo/discover-crispr-clinical-trials.json",
  }),
]);

export const DEFAULT_DISCOVER_DEMO_KEY = DISCOVER_DEMOS[0].key;

export function findDiscoverDemo(keyOrQuery) {
  const needle = String(keyOrQuery || "").trim().toLowerCase();
  if (!needle) return DISCOVER_DEMOS[0];
  return (
    DISCOVER_DEMOS.find(
      (entry) =>
        entry.key === needle ||
        entry.query.toLowerCase() === needle,
    ) || DISCOVER_DEMOS[0]
  );
}

export function createDiscoverDemoClient({ fetchImpl = globalThis.fetch } = {}) {
  const cache = new Map();

  async function loadDemo(keyOrQuery = DEFAULT_DISCOVER_DEMO_KEY) {
    const entry = findDiscoverDemo(keyOrQuery);
    if (!cache.has(entry.key)) {
      const pending = (async () => {
        const response = await fetchImpl(entry.snapshotPath, {
          headers: { Accept: "application/json" },
        });
        if (!response.ok) {
          throw new Error(`Could not load Discover demo snapshot (${response.status}).`);
        }
        const snapshot = await response.json();
        if (!snapshot?.plan || !Array.isArray(snapshot?.results)) {
          throw new Error("Preloaded Discover demo snapshot is missing plan or results.");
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
