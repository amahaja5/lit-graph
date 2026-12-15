import { createApiClient, DEFAULT_EXPANSION_LIMIT } from "./apiClient.js";
import {
  DEFAULT_DEMO_KEY,
  DEMO_PAPERS,
  createDemoClient,
  getPrebakedExpansion,
  hasPrebakedExpansion,
  isDemoMode,
} from "./graph/demoCatalog.js";
import {
  DEFAULT_EXPANSION_PAPERS_PER_SIDE,
  normalizeExpansionCount,
} from "./graph/expansionSettings.js";
import { computeGraphPanelHeight } from "./graph/graphSizing.js";
import { GraphStore } from "./graph/graphStore.js";
import {
  formatAuthorNames,
  normalizeCitationBatch,
  normalizeRadioBatch,
  normalizeReferenceBatch,
  toPaperNode,
} from "./graph/normalize.js";
import { createReviewExporter } from "./review/export.js";
import { formatErrorMessage } from "./shared/errors.js";
import {
  EXPANSION_MODE_LESSER_KNOWN_SAMPLE,
  EXPANSION_MODE_RELEVANCE,
  selectCandidatesForMode,
} from "./graph/rank.js";
import {
  FOCUS_ALL,
  VIBE_MODE_BALANCED,
  isExplicitPaperIdentifier,
  selectDynamicCandidates,
} from "./graph/vibeRank.js";
import { createGraphRenderer } from "./graph/graphRenderer.js";
import { createHoverTip } from "./shared/hoverTip.js";
import { createSearchBar } from "./graph/searchBar.js";
import { createSidecar } from "./graph/sidecar.js";
import { createReviewCart } from "./review/reviewCart.js";
import { createZoteroCartSaver } from "./review/zoteroCart.js";
import { onZoteroChange, signInToZotero, zoteroStatus } from "./shared/zoteroAccount.js";

const EXPANSION_LIMIT = DEFAULT_EXPANSION_LIMIT;
const MAX_EMBEDDING_IDS = 200;
const MAX_RADIO_COUSINS = 10;
const COPYRIGHT_START_YEAR = 2026;
const $current_year = new Date().getFullYear();

const elements = {
  demoBar: document.querySelector("#demo-bar"),
  demoPresets: document.querySelector("#demo-presets"),
  demoSignInBtn: document.querySelector("#demo-signin-btn"),
  demoRequestLink: document.querySelector("#demo-request-link"),
  searchForm: document.querySelector("#search-form"),
  searchInput: document.querySelector("#paper-id-input"),
  searchSubmit: document.querySelector("#search-submit"),
  searchResultsPanel: document.querySelector("#search-results-panel"),
  searchResultsTitle: document.querySelector("#search-results-title"),
  searchResultsClose: document.querySelector("#search-results-close"),
  searchResultsList: document.querySelector("#search-results-list"),
  wanderPanel: document.querySelector("#wander-panel"),
  wanderSubtitle: document.querySelector("#wander-subtitle"),
  wanderStatus: document.querySelector("#wander-status"),
  wanderShelves: document.querySelector("#wander-shelves"),
  wanderShuffleBtn: document.querySelector("#wander-shuffle-btn"),
  wanderCloseBtn: document.querySelector("#wander-close-btn"),
  wanderToolbarBtn: document.querySelector("#wander-toolbar-btn"),
  wanderEmptyWrap: document.querySelector("#graph-empty-wander"),
  wanderEmptyBtn: document.querySelector("#wander-empty-btn"),
  globalStatus: document.querySelector("#global-status"),
  globalError: document.querySelector("#global-error"),
  globalNotices: document.querySelector("#global-notices"),
  hoverTip: document.querySelector("#hover-tip"),
  graphSvg: document.querySelector("#graph-svg"),
  graphPanel: document.querySelector(".graph-panel"),
  graphEmpty: document.querySelector("#graph-empty"),
  graphSummary: document.querySelector("#graph-summary"),
  resetViewBtn: document.querySelector("#reset-view-btn"),
  layoutModeBtn: document.querySelector("#layout-mode-btn"),
  yearBarsBtn: document.querySelector("#year-bars-btn"),
  expansionModeSelect: document.querySelector("#expansion-mode-select"),
  focusFilterSelect: document.querySelector("#focus-filter-select"),
  yearWindowSelect: document.querySelector("#year-window-select"),
  hideSurveysToggle: document.querySelector("#hide-surveys-toggle"),
  expansionCountInput: document.querySelector("#expansion-count-input"),
  layoutHint: document.querySelector("#layout-hint"),
  discoveryBar: document.querySelector("#graph-discovery-bar"),
  retuneVibeBtn: document.querySelector("#retune-vibe-btn"),
  paperRadioBtn: document.querySelector("#paper-radio-btn"),
  analyzeStancesBtn: document.querySelector("#analyze-stances-btn"),
  fetchSliceBtn: document.querySelector("#fetch-slice-btn"),
  poolSummary: document.querySelector("#pool-summary"),
  sidecarEmpty: document.querySelector("#sidecar-empty"),
  sidecarContent: document.querySelector("#sidecar-content"),
  sidecarTitle: document.querySelector("#sidecar-title"),
  sidecarReasons: document.querySelector("#sidecar-reasons"),
  sidecarMeta: document.querySelector("#sidecar-meta"),
  sidecarAuthors: document.querySelector("#sidecar-authors"),
  sidecarTldr: document.querySelector("#sidecar-tldr"),
  sidecarAbstract: document.querySelector("#sidecar-abstract"),
  sidecarExpandBtn: document.querySelector("#sidecar-expand-btn"),
  sidecarReviewBtn: document.querySelector("#sidecar-review-btn"),
  sidecarDismissBtn: document.querySelector("#sidecar-dismiss-btn"),
  sidecarSnippetsBtn: document.querySelector("#sidecar-snippets-btn"),
  sidecarCommentary: document.querySelector("#sidecar-commentary"),
  sidecarSnippets: document.querySelector("#sidecar-snippets"),
  sidecarSourceLink: document.querySelector("#sidecar-source-link"),
  sidecarState: document.querySelector("#sidecar-state"),
  reviewCount: document.querySelector("#review-count"),
  reviewList: document.querySelector("#review-list"),
  exportSortSelect: document.querySelector("#export-bibtex-sort"),
  exportBibtexBtn: document.querySelector("#export-bibtex-btn"),
  exportIdentifiersBtn: document.querySelector("#export-identifiers-btn"),
  reviewDemoNote: document.querySelector("#review-demo-note"),
  reviewSection: document.querySelector("#review-section"),
  copyrightText: document.querySelector("#copyright-text"),
};

const store = new GraphStore();
const api = createApiClient();
const demoClient = createDemoClient();
let demoMode = false;
let activeDemoKey = DEFAULT_DEMO_KEY;
let activeDemoSnapshot = null;
let contactFetched = false;
let radioLoading = false;
let stancesLoading = false;
let sliceLoading = false;
let wanderLoading = false;
const snippetStateByPaperId = new Map();

const renderer = createGraphRenderer({
  svgEl: elements.graphSvg,
  onNodeClick: handleNodeClick,
  onNodeHover: (node) => renderer.setHoveredNode(node?.paperId ?? null),
  initialYearBarsEnabled: true,
});

const searchBar = createSearchBar({
  formEl: elements.searchForm,
  inputEl: elements.searchInput,
  submitBtnEl: elements.searchSubmit,
  statusEl: elements.globalStatus,
  errorEl: elements.globalError,
  onSubmit: handleSearchSubmit,
});

const hoverTip = createHoverTip({
  tipEl: elements.hoverTip,
});

const sidecar = createSidecar({
  emptyEl: elements.sidecarEmpty,
  contentEl: elements.sidecarContent,
  titleEl: elements.sidecarTitle,
  reasonsEl: elements.sidecarReasons,
  metaEl: elements.sidecarMeta,
  authorsEl: elements.sidecarAuthors,
  tldrEl: elements.sidecarTldr,
  abstractEl: elements.sidecarAbstract,
  expandBtnEl: elements.sidecarExpandBtn,
  reviewBtnEl: elements.sidecarReviewBtn,
  dismissBtnEl: elements.sidecarDismissBtn,
  snippetsBtnEl: elements.sidecarSnippetsBtn,
  snippetsWrapEl: elements.sidecarSnippets,
  commentaryEl: elements.sidecarCommentary,
  sourceLinkEl: elements.sidecarSourceLink,
  stateEl: elements.sidecarState,
  onExpand: expandNode,
  onToggleReview: toggleReviewSelection,
  onDismiss: handleDismissNode,
  onFindSnippets: handleFindSnippets,
});

const reviewCart = createReviewCart({
  countEl: elements.reviewCount,
  listEl: elements.reviewList,
  exportBibtexBtnEl: elements.exportBibtexBtn,
  exportIdentifiersBtnEl: elements.exportIdentifiersBtn,
  exportSortEl: elements.exportSortSelect,
  onExportBibtex: (options) => {
    if (demoMode) {
      setError("Sign in with an approved Zotero account to export BibTeX.");
      return;
    }
    return exportReview("bibtex", options);
  },
  onExportIdentifiers: (options) => {
    if (demoMode) {
      setError("Sign in with an approved Zotero account to export identifiers.");
      return;
    }
    return exportReview("identifiers", options);
  },
  onSelectNode: selectNode,
});

const zoteroCart = createZoteroCartSaver({
  els: {
    name: document.querySelector("#cart-zotero-name"),
    save: document.querySelector("#cart-zotero-save"),
    status: document.querySelector("#cart-zotero-status"),
    open: document.querySelector("#cart-zotero-open"),
  },
  getNodes: () => store.getReviewCartNodes(),
  getSeedTitle: () => store.getNode(store.seedPaperId)?.title,
  account: { status: zoteroStatus, signIn: signInToZotero },
});

function renderDemoPresets() {
  if (!elements.demoPresets) return;
  elements.demoPresets.replaceChildren();
  for (const paper of DEMO_PAPERS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "demo-preset-btn";
    button.dataset.demoKey = paper.key;
    button.setAttribute("aria-pressed", String(demoMode && activeDemoKey === paper.key));

    const top = document.createElement("span");
    top.className = "demo-preset-top";
    const badge = document.createElement("span");
    badge.className = "demo-preset-badge";
    badge.textContent = paper.badge;
    const idSpan = document.createElement("span");
    idSpan.textContent = paper.seedInput;
    top.append(badge, idSpan);

    const title = document.createElement("span");
    title.className = "demo-preset-title";
    title.textContent = paper.title;

    const meta = document.createElement("span");
    meta.className = "demo-preset-meta";
    meta.textContent = paper.subtitle;

    button.append(top, title, meta);
    button.addEventListener("click", () => loadDemoPaper(paper.key));
    elements.demoPresets.append(button);
  }
}

function updateDemoPresetSelection() {
  if (!elements.demoPresets) return;
  for (const btn of elements.demoPresets.querySelectorAll("button[data-demo-key]")) {
    btn.setAttribute("aria-pressed", String(demoMode && btn.dataset.demoKey === activeDemoKey));
  }
}

async function hydrateDemoContactLink() {
  if (contactFetched || !elements.demoRequestLink) return;
  contactFetched = true;
  try {
    const res = await fetch("/api/contact", { headers: { Accept: "application/json" } });
    const contact = res.ok ? await res.json() : null;
    if (!contact?.email) return;
    const body = [
      "Hi,", "",
      "I'd like access to Groundwork.", "",
      "Name: ",
      "Zotero username: ",
      "What I would like to use it for: ",
    ].join("\n");
    elements.demoRequestLink.href = `mailto:${contact.email}?subject=${encodeURIComponent("Groundwork access request")}&body=${encodeURIComponent(body)}`;
    elements.demoRequestLink.hidden = false;
  } catch { /* Optional access-request link stays hidden when unconfigured. */ }
}

function applyAccessMode(status) {
  const wasDemo = demoMode;
  demoMode = isDemoMode(status, { search: window.location.search });

  if (elements.demoBar) elements.demoBar.hidden = !demoMode;
  if (elements.demoSignInBtn) {
    const canSignIn = Boolean(status?.configured);
    elements.demoSignInBtn.hidden = Boolean(status?.connected);
    elements.demoSignInBtn.disabled = !canSignIn;
    elements.demoSignInBtn.title = !canSignIn ? "Zotero sign-in is not set up on this server." : "";
  }
  if (elements.reviewDemoNote) elements.reviewDemoNote.hidden = !demoMode;
  if (demoMode && elements.searchResultsPanel) elements.searchResultsPanel.hidden = true;
  if (demoMode && elements.wanderPanel) elements.wanderPanel.hidden = true;
  if (elements.wanderToolbarBtn) elements.wanderToolbarBtn.hidden = demoMode;
  if (elements.wanderEmptyWrap) elements.wanderEmptyWrap.hidden = demoMode;

  searchBar.setLocked(demoMode, {
    placeholder: "Sign in with an approved Zotero account to search topics or load any DOI, arXiv, PMID, or NBER paper",
    buttonLabel: "Sign in to search",
  });

  const lockHint = demoMode ? "Sign in with an approved account to use dynamic discovery controls." : "";
  for (const el of [
    elements.expansionModeSelect,
    elements.focusFilterSelect,
    elements.yearWindowSelect,
    elements.hideSurveysToggle,
    elements.expansionCountInput,
  ]) {
    if (!el) continue;
    el.disabled = demoMode;
    el.title = lockHint;
  }

  updateDemoPresetSelection();
  zoteroCart.render();

  if (demoMode) {
    hydrateDemoContactLink();
    const onExplore = !location.hash || location.hash === "#explore";
    if (onExplore && (!store.seedPaperId || (!wasDemo && !activeDemoSnapshot))) {
      loadDemoPaper(activeDemoKey || DEFAULT_DEMO_KEY);
    } else {
      renderApp();
    }
  } else {
    activeDemoSnapshot = null;
    if (wasDemo) {
      setStatus("Signed in. Live semantic search, vibe discovery, Paper Radio, and exports are unlocked.");
      clearError();
    }
    renderApp();
  }
}

elements.demoSignInBtn?.addEventListener("click", () => {
  signInToZotero().catch((error) => setError(formatErrorMessage(error)));
});

onZoteroChange(applyAccessMode);

let activeSeedRequestId = 0;
const pendingNodeDetailFetches = new Set();
const completedNodeDetailFetches = new Set();
const exportReview = createReviewExporter({ api, store, setStatus, setError, clearError });
let lastNoticeKeys = new Set();

elements.resetViewBtn.addEventListener("click", () => renderer.resetView());
elements.layoutModeBtn.addEventListener("click", toggleLayoutMode);
elements.yearBarsBtn.addEventListener("click", toggleYearBars);
elements.expansionModeSelect.addEventListener("change", handleDiscoveryFilterChange);
elements.focusFilterSelect?.addEventListener("change", handleDiscoveryFilterChange);
elements.yearWindowSelect?.addEventListener("change", handleDiscoveryFilterChange);
elements.hideSurveysToggle?.addEventListener("change", handleDiscoveryFilterChange);
elements.expansionCountInput.addEventListener("change", handleExpansionCountChange);
elements.retuneVibeBtn?.addEventListener("click", handleRetuneVibe);
elements.paperRadioBtn?.addEventListener("click", handlePaperRadio);
elements.analyzeStancesBtn?.addEventListener("click", handleAnalyzeStances);
elements.fetchSliceBtn?.addEventListener("click", handleFetchYearSlice);
elements.searchResultsClose?.addEventListener("click", () => {
  if (elements.searchResultsPanel) elements.searchResultsPanel.hidden = true;
});
elements.wanderEmptyBtn?.addEventListener("click", handleWanderShelves);
elements.wanderToolbarBtn?.addEventListener("click", handleWanderShelves);
elements.wanderShuffleBtn?.addEventListener("click", handleWanderShelves);
elements.wanderCloseBtn?.addEventListener("click", () => {
  if (elements.wanderPanel) elements.wanderPanel.hidden = true;
});
window.addEventListener("resize", () => renderApp());
window.addEventListener("litgraph-workspace", (event) => {
  if (event.detail === "explore" && demoMode && !store.seedPaperId) {
    loadDemoPaper(activeDemoKey || DEFAULT_DEMO_KEY);
  }
});

renderDemoPresets();
renderApp();
updateFooterYear();
if (zoteroStatus() !== null) {
  applyAccessMode(zoteroStatus());
} else if (isDemoMode(null, { search: window.location.search }) && new URLSearchParams(window.location.search).has("demo")) {
  applyAccessMode(null);
}
searchBar.focus();

async function handleSearchSubmit(rawQuery) {
  if (demoMode) {
    setError("Live paper search requires an approved Zotero account. Choose one of the 3 preloaded demo papers above.");
    return;
  }
  const query = String(rawQuery || "").trim();
  if (!query) return;

  if (isExplicitPaperIdentifier(query)) {
    if (elements.searchResultsPanel) elements.searchResultsPanel.hidden = true;
    await loadSeedPaper(query);
    return;
  }

  const requestId = ++activeSeedRequestId;
  searchBar.setLoading(true);
  setStatus(`Searching Semantic Scholar for "${query}"...`);
  clearError();

  try {
    const result = await api.searchPapers(query, { limit: 12 });
    if (requestId !== activeSeedRequestId) return;
    const papers = Array.isArray(result?.data) ? result.data.map((p) => toPaperNode(p)).filter(Boolean) : [];
    renderSearchResults(query, papers, result?.total);
    setStatus(
      papers.length
        ? `Found ${papers.length} papers for "${query}". Pick one to build its vibe graph.`
        : `No papers matched "${query}". Try broader terms or an explicit DOI / arXiv / PMID / NBER ID.`,
    );
  } catch (error) {
    if (requestId !== activeSeedRequestId) return;
    setError(formatErrorMessage(error));
    setStatus("");
  } finally {
    if (requestId === activeSeedRequestId) {
      searchBar.setLoading(false);
    }
  }
}

function renderSearchResults(query, papers, total) {
  if (!elements.searchResultsPanel || !elements.searchResultsList) return;
  elements.searchResultsList.replaceChildren();
  elements.searchResultsTitle.textContent = Number.isFinite(total)
    ? `Search results for "${query}" (${papers.length} of ${total.toLocaleString()})`
    : `Search results for "${query}" (${papers.length})`;

  if (!papers.length) {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = "No matching papers found.";
    elements.searchResultsList.append(li);
    elements.searchResultsPanel.hidden = false;
    return;
  }

  for (const paper of papers) {
    const li = document.createElement("li");
    li.className = "search-result-item";

    const body = document.createElement("div");
    const title = document.createElement("div");
    title.className = "search-result-title";
    title.textContent = paper.title;

    const metaParts = [
      formatAuthorNames(paper.authors, { max: 3 }),
      paper.year ?? "Year unknown",
      paper.venue || null,
      `${paper.citationCount.toLocaleString()} citations`,
      paper.fieldsOfStudy?.length ? paper.fieldsOfStudy.slice(0, 2).join(", ") : null,
    ].filter(Boolean);
    const meta = document.createElement("div");
    meta.className = "search-result-meta";
    meta.textContent = metaParts.join(" · ");

    body.append(title, meta);
    if (paper.tldr) {
      const tldr = document.createElement("p");
      tldr.className = "search-result-tldr";
      tldr.textContent = paper.tldr;
      body.append(tldr);
    }

    const loadBtn = document.createElement("button");
    loadBtn.type = "button";
    loadBtn.className = "search-result-load";
    loadBtn.textContent = "Load Seed";
    loadBtn.addEventListener("click", () => {
      elements.searchResultsPanel.hidden = true;
      searchBar.setValue(paper.paperId);
      loadSeedPaper(paper.paperId);
    });

    li.append(body, loadBtn);
    elements.searchResultsList.append(li);
  }

  elements.searchResultsPanel.hidden = false;
}

async function handleWanderShelves() {
  if (demoMode || wanderLoading || !elements.wanderPanel) return;
  wanderLoading = true;
  elements.wanderPanel.hidden = false;
  if (elements.searchResultsPanel) elements.searchResultsPanel.hidden = true;
  if (elements.wanderShuffleBtn) elements.wanderShuffleBtn.disabled = true;
  if (elements.wanderEmptyBtn) elements.wanderEmptyBtn.disabled = true;
  if (elements.wanderToolbarBtn) elements.wanderToolbarBtn.disabled = true;
  if (elements.wanderStatus) {
    elements.wanderStatus.hidden = false;
    elements.wanderStatus.classList.remove("audit-error");
    elements.wanderStatus.textContent = "Sampling your Zotero library and building Author B-Sides, Cross-Aisle, and Dusty Corner shelves…";
  }
  clearError();

  try {
    const data = await api.wanderZoteroShelves();
    renderWanderShelves(data);
  } catch (error) {
    if (elements.wanderShelves) elements.wanderShelves.replaceChildren();
    if (elements.wanderStatus) {
      elements.wanderStatus.hidden = false;
      elements.wanderStatus.classList.add("audit-error");
      elements.wanderStatus.textContent = formatErrorMessage(error);
    }
  } finally {
    wanderLoading = false;
    if (elements.wanderShuffleBtn) elements.wanderShuffleBtn.disabled = false;
    if (elements.wanderEmptyBtn) elements.wanderEmptyBtn.disabled = false;
    if (elements.wanderToolbarBtn) elements.wanderToolbarBtn.disabled = false;
  }
}

function renderWanderShelves(data) {
  if (!elements.wanderShelves || !elements.wanderStatus) return;
  elements.wanderShelves.replaceChildren();

  const shelves = Array.isArray(data?.shelves) ? data.shelves : [];
  if (elements.wanderSubtitle) {
    elements.wanderSubtitle.textContent = data?.resolvedCount
      ? `Sampled ${data.sampledLibraryCount} Zotero items (${data.resolvedCount} matched in Semantic Scholar) — pick a spine to explore.`
      : "Serendipitous picks seeded from your personal Zotero library.";
  }

  if (!shelves.length) {
    elements.wanderStatus.hidden = false;
    elements.wanderStatus.classList.remove("audit-error");
    elements.wanderStatus.textContent = "No matched scholarly items with DOIs, arXiv IDs, or titles were found in your Zotero sample yet.";
    return;
  }

  elements.wanderStatus.hidden = true;
  for (const shelf of shelves) {
    const col = document.createElement("section");
    col.className = "wander-shelf";

    const head = document.createElement("div");
    head.className = "wander-shelf-head";
    const h4 = document.createElement("h4");
    h4.textContent = shelf.title;
    const sub = document.createElement("p");
    sub.className = "muted";
    sub.textContent = shelf.subtitle;
    head.append(h4, sub);

    const ul = document.createElement("ul");
    ul.className = "wander-card-list";
    for (const item of shelf.items || []) {
      const li = document.createElement("li");
      li.className = "wander-card";
      li.dataset.shelf = shelf.id;

      const top = document.createElement("div");
      top.className = "wander-card-top";
      if (item.badge) {
        const badge = document.createElement("span");
        badge.className = "wander-card-badge";
        badge.textContent = item.badge;
        top.append(badge);
      }
      if (item.provenance) {
        const prov = document.createElement("span");
        prov.textContent = item.provenance;
        top.append(prov);
      }

      const title = document.createElement("div");
      title.className = "wander-card-title";
      title.textContent = item.title;

      const meta = document.createElement("div");
      meta.className = "wander-card-meta";
      meta.textContent = [
        formatAuthorNames(item.authors, { max: 3 }),
        item.year ?? null,
        item.venue || null,
        `${(item.citationCount || 0).toLocaleString()} citations`,
      ].filter(Boolean).join(" · ");

      li.append(top, title, meta);
      if (item.tldr) {
        const tldr = document.createElement("p");
        tldr.className = "wander-card-tldr";
        tldr.textContent = item.tldr;
        li.append(tldr);
      }

      const actions = document.createElement("div");
      actions.className = "wander-card-actions";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "Explore in Graph";
      btn.addEventListener("click", () => {
        elements.wanderPanel.hidden = true;
        searchBar.setValue(item.paperId);
        loadSeedPaper(item.paperId);
      });
      actions.append(btn);
      li.append(actions);
      ul.append(li);
    }

    col.append(head, ul);
    elements.wanderShelves.append(col);
  }
}

async function loadDemoPaper(demoKey) {
  const requestId = ++activeSeedRequestId;
  activeDemoKey = demoKey;
  updateDemoPresetSelection();
  setStatus("Loading preloaded demo graph...");
  clearError();

  try {
    const { entry, snapshot } = await demoClient.loadDemo(demoKey);
    if (requestId !== activeSeedRequestId) return;

    activeDemoKey = entry.key;
    activeDemoSnapshot = snapshot;
    updateDemoPresetSelection();

    const rootNode = toPaperNode(snapshot.paper, { isRoot: true, state: "unexplored" });
    if (!rootNode) {
      throw new Error("Demo snapshot contained invalid paper data.");
    }

    store.setRoot(rootNode);
    pendingNodeDetailFetches.clear();
    completedNodeDetailFetches.clear();
    snippetStateByPaperId.clear();

    const citationBatch = normalizeCitationBatch(rootNode.paperId, snapshot.citations);
    const referenceBatch = normalizeReferenceBatch(rootNode.paperId, snapshot.references);
    const topCitations = selectCandidatesForMode(citationBatch.candidates, DEFAULT_EXPANSION_PAPERS_PER_SIDE, {
      mode: EXPANSION_MODE_RELEVANCE,
    });
    const topReferences = selectCandidatesForMode(referenceBatch.candidates, DEFAULT_EXPANSION_PAPERS_PER_SIDE, {
      mode: EXPANSION_MODE_RELEVANCE,
    });

    store.setNodeState(rootNode.paperId, "loading");
    store.mergeExpansion(rootNode.paperId, [...topCitations, ...topReferences]);

    const prebakedCount = Object.keys(snapshot.expansions || {}).length;
    setStatus(
      `Loaded ${entry.badge} demo: ${entry.title}${prebakedCount ? ` (${prebakedCount} neighbor node${prebakedCount === 1 ? "" : "s"} include a preloaded 2nd-hop expansion).` : "."}`,
    );
    renderApp();
  } catch (error) {
    if (requestId !== activeSeedRequestId) return;
    setError(formatErrorMessage(error));
    setStatus("");
    renderApp();
  }
}

async function loadSeedPaper(rawPaperId) {
  if (demoMode) {
    setError("Live paper search requires an approved Zotero account. Choose one of the 3 preloaded demo papers above.");
    return;
  }
  const paperId = String(rawPaperId || "").trim();
  if (!paperId) return;

  const requestId = ++activeSeedRequestId;
  searchBar.setLoading(true);
  setStatus(`Loading seed paper: ${paperId}`);
  clearError();

  try {
    const paper = await api.fetchPaper(paperId);
    if (requestId !== activeSeedRequestId) return;

    const rootNode = toPaperNode(paper, { isRoot: true, state: "unexplored" });
    if (!rootNode) {
      throw new Error("Semantic Scholar API returned an invalid paper payload.");
    }

    store.setRoot(rootNode);
    pendingNodeDetailFetches.clear();
    completedNodeDetailFetches.clear();
    snippetStateByPaperId.clear();
    renderApp();
    setStatus("Loaded seed paper. Building a 500-paper candidate pool and computing semantic vibe...");
    await expandNode(rootNode.paperId, {
      isBootstrap: true,
      requestId,
      topNPerSide: getSelectedExpansionCount(),
    });
    if (requestId !== activeSeedRequestId) return;
  } catch (error) {
    if (requestId !== activeSeedRequestId) return;
    setError(formatErrorMessage(error));
    setStatus("");
  } finally {
    if (requestId === activeSeedRequestId) {
      searchBar.setLoading(false);
      renderApp();
    }
  }
}

async function handleNodeClick(node) {
  if (!node?.paperId) return;
  selectNode(node.paperId);
  if (demoMode) {
    const canDemoExpand = store.canExpand(node.paperId) && hasPrebakedExpansion(activeDemoSnapshot, node.paperId);
    setStatus(
      canDemoExpand
        ? "Node selected. This demo node has a preloaded 2nd-hop expansion — click Expand Node (Demo)."
        : "Node selected. Review metadata and abstract in Paper Details.",
    );
    return;
  }
  setStatus("Node selected. Review metadata, vibe reasons, and abstract in Paper Details.");
  await hydrateNodeDetailsIfNeeded(node.paperId);
}

function selectNode(nodeId) {
  store.setSelectedNode(nodeId);
  clearError();
  renderApp();
}

async function hydrateNodeDetailsIfNeeded(nodeId) {
  if (demoMode) return;
  const node = store.getNode(nodeId);
  if (!node) return;

  if (node.abstract || completedNodeDetailFetches.has(nodeId) || pendingNodeDetailFetches.has(nodeId)) {
    return;
  }

  const requestId = activeSeedRequestId;
  pendingNodeDetailFetches.add(nodeId);
  setStatus(`Loading paper details for ${node.title}...`);
  renderApp();

  try {
    const paper = await api.fetchPaper(nodeId);
    if (requestId !== activeSeedRequestId) return;
    const latest = store.getNode(nodeId);
    if (!latest) return;

    const hydratedNode = toPaperNode(paper, {
      state: latest.state,
      isRoot: latest.isRoot,
      errorMessage: latest.errorMessage,
    });
    if (!hydratedNode) {
      throw new Error("Semantic Scholar API returned an invalid paper payload.");
    }

    store.upsertNode({
      ...hydratedNode,
      state: latest.state,
      isRoot: latest.isRoot,
      errorMessage: latest.errorMessage,
    });
    completedNodeDetailFetches.add(nodeId);

    const updatedNode = store.getNode(nodeId);
    if (updatedNode?.isSelected) {
      if (updatedNode.abstract) {
        setStatus("Paper details loaded. Click Expand Node to explore its neighborhood.");
      } else {
        setStatus("Node selected. Abstract unavailable for this paper in Semantic Scholar.");
      }
    }
  } catch (error) {
    if (requestId !== activeSeedRequestId) return;
    const currentNode = store.getNode(nodeId);
    if (currentNode?.isSelected) {
      setError(`Could not load paper details: ${formatErrorMessage(error)}`);
    }
  } finally {
    if (requestId === activeSeedRequestId) {
      pendingNodeDetailFetches.delete(nodeId);
      renderApp();
    }
  }
}

async function expandNode(nodeId, { isBootstrap = false, requestId = activeSeedRequestId, topNPerSide = null } = {}) {
  const node = store.getNode(nodeId);
  if (!node) return;
  if (!store.canExpand(nodeId)) {
    setStatus(node.state === "expanded" ? "Node already expanded (switch Vibe/Focus/Years to re-rank the cached pool)." : "Node expansion already in progress.");
    renderApp();
    return;
  }

  if (demoMode) {
    const prebaked = getPrebakedExpansion(activeDemoSnapshot, nodeId);
    if (!prebaked) {
      setStatus("Demo mode: sign in with an approved Zotero account to expand live.");
      renderApp();
      return;
    }

    store.setNodeState(nodeId, "loading");
    store.setSelectedNode(nodeId);
    clearError();

    const citationBatch = normalizeCitationBatch(nodeId, prebaked.citations);
    const referenceBatch = normalizeReferenceBatch(nodeId, prebaked.references);
    const topCitations = selectCandidatesForMode(citationBatch.candidates, DEFAULT_EXPANSION_PAPERS_PER_SIDE, {
      mode: EXPANSION_MODE_RELEVANCE,
    });
    const topReferences = selectCandidatesForMode(referenceBatch.candidates, DEFAULT_EXPANSION_PAPERS_PER_SIDE, {
      mode: EXPANSION_MODE_RELEVANCE,
    });
    store.mergeExpansion(nodeId, [...topCitations, ...topReferences]);
    setStatus(`Demo expansion complete: added ${topCitations.length} citing and ${topReferences.length} referenced papers.`);
    renderApp();
    return;
  }

  store.setNodeState(nodeId, "loading");
  store.setSelectedNode(nodeId);
  clearError();
  setStatus(
    isBootstrap && node.isRoot
      ? `Fetching up to ${EXPANSION_LIMIT} citations and references for ${node.title}...`
      : `Expanding ${node.title}...`,
  );
  renderApp();

  try {
    const yearWindowParam = buildS2YearParam(getSelectedYearWindow(), store.getNode(store.seedPaperId)?.year);
    const { citations, references } = await api.fetchExpansion(nodeId, {
      limit: EXPANSION_LIMIT,
      offset: 0,
      publicationDateOrYear: yearWindowParam,
    });
    if (requestId != null && requestId !== activeSeedRequestId) return;

    const citationBatch = normalizeCitationBatch(nodeId, citations);
    const referenceBatch = normalizeReferenceBatch(nodeId, references);

    store.setExpansionPool(nodeId, {
      citations: citationBatch.candidates,
      references: referenceBatch.candidates,
      window: yearWindowParam,
    });
    store.setNodeState(nodeId, "expanded");
    store.setExpansionNotice(nodeId, {
      citationsTruncated: citationBatch.truncated,
      referencesTruncated: referenceBatch.truncated,
    });

    projectLiveGraph({ topNPerSide });
    const poolTotal = citationBatch.candidates.length + referenceBatch.candidates.length;
    setStatus(`Fetched ${poolTotal} candidates. Enriching SPECTER2 vibe vectors...`);
    renderApp();

    // Fetch compact Int8 SPECTER2 vectors for the seed + top candidates (1 batch call, non-fatal).
    const idsForEmbeddings = collectEmbeddingIds(nodeId, citationBatch.candidates, referenceBatch.candidates);
    if (idsForEmbeddings.length) {
      try {
        const emb = await api.fetchEmbeddings(idsForEmbeddings);
        if (requestId != null && requestId !== activeSeedRequestId) return;
        const added = store.setVectors(emb?.vectors);
        if (added > 0) {
          projectLiveGraph({ topNPerSide });
          setStatus(
            `Vibe graph ready: ranked ${poolTotal} candidates using ${store.vectors.size} SPECTER2 vectors.`,
          );
        } else {
          setStatus(`Expanded ${node.title} (${poolTotal} candidates ranked by lexical + citation specificity).`);
        }
      } catch {
        if (requestId != null && requestId !== activeSeedRequestId) return;
        setStatus(`Expanded ${node.title} (${poolTotal} candidates ranked without SPECTER2 vectors).`);
      }
    }
  } catch (error) {
    if (requestId != null && requestId !== activeSeedRequestId) return;
    store.setNodeState(nodeId, "error", { errorMessage: formatErrorMessage(error) });
    setError(formatErrorMessage(error));
    setStatus("");
  }

  renderApp();
}

function collectEmbeddingIds(sourceId, citations, references) {
  const ids = [];
  const seen = new Set();
  const push = (id) => {
    if (!id || seen.has(id) || store.vectors.has(id)) return;
    seen.add(id);
    ids.push(id);
  };

  push(store.seedPaperId);
  push(sourceId);
  for (const id of store.reviewCart) push(id);
  for (const id of store.dismissedIds) push(id);

  // Interleave citations & references so both sides get strong SPECTER2 coverage within MAX_EMBEDDING_IDS.
  const maxLen = Math.max(citations.length, references.length);
  for (let i = 0; i < maxLen && ids.length < MAX_EMBEDDING_IDS; i += 1) {
    if (citations[i]?.targetPaper?.paperId) push(citations[i].targetPaper.paperId);
    if (ids.length >= MAX_EMBEDDING_IDS) break;
    if (references[i]?.targetPaper?.paperId) push(references[i].targetPaper.paperId);
  }
  return ids.slice(0, MAX_EMBEDDING_IDS);
}

function projectLiveGraph({ topNPerSide = null } = {}) {
  if (demoMode || !store.seedPaperId) return;
  const selectionLimit = normalizeExpansionCount(topNPerSide ?? getSelectedExpansionCount(), {
    fallback: DEFAULT_EXPANSION_PAPERS_PER_SIDE,
    max: 100,
  });
  const mode = getSelectedVibeMode();
  const focus = getSelectedFocusFilter();
  const hideSurveys = Boolean(elements.hideSurveysToggle?.checked);
  const seedNode = store.getNode(store.seedPaperId);
  const yearRange = computeLocalYearRange(getSelectedYearWindow(), seedNode?.year);

  store.reprojectFromPools({
    selectCandidates: (candidates, relation, vibeContext) => {
      if (mode === EXPANSION_MODE_LESSER_KNOWN_SAMPLE) {
        const filtered = candidates.filter((c) => {
          const p = c?.targetPaper;
          if (!p?.paperId || vibeContext.dismissedIds.has(p.paperId)) return false;
          if (yearRange && relation === "citation") {
            if (yearRange.minYear != null && (!Number.isInteger(p.year) || p.year < yearRange.minYear)) return false;
            if (yearRange.maxYear != null && (!Number.isInteger(p.year) || p.year > yearRange.maxYear)) return false;
          }
          return true;
        });
        return selectCandidatesForMode(filtered, selectionLimit, { mode: EXPANSION_MODE_LESSER_KNOWN_SAMPLE });
      }
      return selectDynamicCandidates(candidates, selectionLimit, {
        ...vibeContext,
        vibeMode: mode,
        focus,
        hideSurveys,
        relation,
        seedYear: seedNode?.year,
        yearRange: relation === "citation" ? yearRange : null,
      });
    },
    selectRadio: (candidates, vibeContext) => selectDynamicCandidates(candidates, MAX_RADIO_COUSINS, {
      ...vibeContext,
      vibeMode: mode === EXPANSION_MODE_LESSER_KNOWN_SAMPLE ? VIBE_MODE_BALANCED : mode,
      focus,
      hideSurveys,
      relation: "related",
      seedYear: seedNode?.year,
      yearRange,
    }),
  });
}

function handleDiscoveryFilterChange() {
  if (demoMode) return;
  if (store.expansionPools.size > 0 || store.radioCandidates.length > 0) {
    projectLiveGraph();
    setStatus("Re-ranked cached candidate pool with 0 API calls.");
    clearError();
    renderApp();
  } else {
    setStatus("Discovery filter updated for upcoming expansions.");
    clearError();
    renderApp();
  }
}

function handleExpansionCountChange() {
  const count = getSelectedExpansionCount();
  elements.expansionCountInput.value = String(count);
  if (!demoMode && store.expansionPools.size > 0) {
    projectLiveGraph({ topNPerSide: count });
    setStatus(`Showing up to ${count} papers per side from cached pool (0 API calls).`);
    clearError();
    renderApp();
    return;
  }
  setStatus(`Future expansions will keep up to ${count} papers per side.`);
  clearError();
}

function handleRetuneVibe() {
  if (demoMode || !store.seedPaperId) return;
  projectLiveGraph();
  const pos = store.reviewCart.size;
  const neg = store.dismissedIds.size;
  setStatus(
    `Retuned graph to your vibe (${pos} saved, ${neg} dismissed) using cached vectors (0 API calls).`,
  );
  clearError();
  renderApp();
}

function handleDismissNode(nodeId) {
  if (demoMode || !nodeId || nodeId === store.seedPaperId) return;
  const node = store.getNode(nodeId);
  if (!store.dismissNode(nodeId)) return;
  projectLiveGraph();
  setStatus(
    `Marked "${node?.title || "paper"}" as less like this and retuned away from it.`,
  );
  clearError();
  renderApp();
}

async function handlePaperRadio() {
  if (demoMode || radioLoading || !store.seedPaperId) return;
  const requestId = activeSeedRequestId;
  const positivePaperIds = [...new Set([store.seedPaperId, ...store.reviewCart])];
  const negativePaperIds = [...store.dismissedIds];

  radioLoading = true;
  clearError();
  setStatus("Tuning Paper Radio for unlinked cousin papers...");
  renderApp();

  try {
    const response = await api.fetchRadioRecommendations({
      positivePaperIds,
      negativePaperIds,
      limit: 30,
    });
    if (requestId !== activeSeedRequestId) return;

    const batch = normalizeRadioBatch(store.seedPaperId, response);
    // Filter out papers already directly linked as citations/references of the seed so Radio adds fresh unlinked cousins.
    const existingPoolIds = new Set([store.seedPaperId]);
    for (const pool of store.expansionPools.values()) {
      for (const c of [...pool.citations, ...pool.references]) {
        if (c?.targetPaper?.paperId) existingPoolIds.add(c.targetPaper.paperId);
      }
    }
    const freshCousins = batch.candidates.filter((c) => !existingPoolIds.has(c.targetPaper.paperId));
    store.setRadioCandidates(store.seedPaperId, freshCousins);

    const missingVecIds = freshCousins
      .map((c) => c.targetPaper.paperId)
      .filter((id) => !store.vectors.has(id))
      .slice(0, 60);
    if (missingVecIds.length) {
      try {
        const emb = await api.fetchEmbeddings(missingVecIds);
        if (requestId === activeSeedRequestId) store.setVectors(emb?.vectors);
      } catch { /* Lexical fallback still scores Radio cousins cleanly. */ }
    }
    if (requestId !== activeSeedRequestId) return;

    projectLiveGraph();
    setStatus(
      freshCousins.length
        ? `Paper Radio added up to ${Math.min(MAX_RADIO_COUSINS, freshCousins.length)} unlinked cousin papers (dashed blue links).`
        : "Paper Radio did not find additional unlinked cousins beyond the current neighborhood.",
    );
  } catch (error) {
    if (requestId !== activeSeedRequestId) return;
    setError(`Paper Radio failed: ${formatErrorMessage(error)}`);
    setStatus("");
  } finally {
    radioLoading = false;
    renderApp();
  }
}

async function handleAnalyzeStances() {
  if (demoMode || stancesLoading || !store.seedPaperId) return;
  const requestId = activeSeedRequestId;
  const seed = store.getNode(store.seedPaperId);
  const candidates = [];
  const seen = new Set();

  for (const pool of store.expansionPools.values()) {
    for (const cand of pool.citations) {
      const id = cand?.targetPaper?.paperId;
      if (!id || seen.has(id) || !cand.contexts?.length) continue;
      seen.add(id);
      candidates.push({
        paperId: id,
        title: cand.targetPaper.title,
        contexts: cand.contexts.slice(0, 2),
      });
      if (candidates.length >= 20) break;
    }
    if (candidates.length >= 20) break;
  }

  if (!candidates.length) {
    setStatus("No citing papers with citation-context excerpts are available in the current pool.");
    return;
  }

  stancesLoading = true;
  clearError();
  setStatus(`Analyzing citation stances for ${candidates.length} citing papers with TypeSafe...`);
  renderApp();

  try {
    const res = await api.classifyStances({
      seedTitle: seed?.title || "",
      seedAbstract: seed?.abstract || "",
      candidates,
    });
    if (requestId !== activeSeedRequestId) return;
    if (!res?.configured) {
      setStatus("TypeSafe is not configured on this server; using built-in S2 intent and lexical critique signals.");
    } else {
      const count = Object.keys(res.stances || {}).length;
      store.setStances(res.stances || {});
      projectLiveGraph();
      setStatus(`Classified stances for ${count} citing papers (switch Focus to Critiques or Methodology to highlight them).`);
    }
  } catch (error) {
    if (requestId !== activeSeedRequestId) return;
    setError(`Stance analysis failed: ${formatErrorMessage(error)}`);
    setStatus("");
  } finally {
    stancesLoading = false;
    renderApp();
  }
}

async function handleFetchYearSlice() {
  if (demoMode || sliceLoading || !store.seedPaperId) return;
  const requestId = activeSeedRequestId;
  const seed = store.getNode(store.seedPaperId);
  const yearParam = buildS2YearParam(getSelectedYearWindow(), seed?.year);
  if (!yearParam) return;

  sliceLoading = true;
  clearError();
  setStatus(`Fetching Semantic Scholar citations for ${yearParam}...`);
  renderApp();

  try {
    const citations = await api.fetchCitations(store.seedPaperId, {
      limit: EXPANSION_LIMIT,
      offset: 0,
      publicationDateOrYear: yearParam,
    });
    if (requestId !== activeSeedRequestId) return;
    const batch = normalizeCitationBatch(store.seedPaperId, citations);
    store.mergeExpansionPool(store.seedPaperId, { citations: batch.candidates, window: yearParam });

    const missingIds = batch.candidates
      .map((c) => c.targetPaper.paperId)
      .filter((id) => !store.vectors.has(id))
      .slice(0, 120);
    if (missingIds.length) {
      try {
        const emb = await api.fetchEmbeddings(missingIds);
        if (requestId === activeSeedRequestId) store.setVectors(emb?.vectors);
      } catch { /* Optional vectors */ }
    }
    if (requestId !== activeSeedRequestId) return;

    projectLiveGraph();
    setStatus(`Merged ${batch.candidates.length} citations from ${yearParam} into the candidate pool.`);
  } catch (error) {
    if (requestId !== activeSeedRequestId) return;
    setError(`Could not fetch year slice: ${formatErrorMessage(error)}`);
    setStatus("");
  } finally {
    sliceLoading = false;
    renderApp();
  }
}

async function handleFindSnippets(nodeId) {
  if (demoMode || !nodeId) return;
  const node = store.getNode(nodeId);
  if (!node?.title) return;

  const requestId = activeSeedRequestId;
  snippetStateByPaperId.set(nodeId, { loading: true, items: [], error: "" });
  renderApp();

  const shortTitle = node.title
    .replace(/[^a-zA-Z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2)
    .slice(0, 7)
    .join(" ");
  const query = `${shortTitle} limitation critique replication alternative`.trim();

  try {
    const response = await api.searchSnippets(query, { limit: 10 });
    if (requestId !== activeSeedRequestId) return;
    const items = (Array.isArray(response?.data) ? response.data : [])
      .map((row) => ({
        text: String(row?.snippet?.text || "").trim(),
        paperId: row?.paper?.corpusId ? `CorpusId:${row.paper.corpusId}` : row?.paper?.paperId || "",
        title: row?.paper?.title || "Untitled paper",
      }))
      .filter((item) => item.text);
    snippetStateByPaperId.set(nodeId, {
      loading: false,
      items,
      error: items.length ? "" : "No full-text critique or method passages found in Semantic Scholar snippets.",
    });
  } catch (error) {
    if (requestId !== activeSeedRequestId) return;
    snippetStateByPaperId.set(nodeId, {
      loading: false,
      items: [],
      error: formatErrorMessage(error),
    });
  }
  renderApp();
}

function toggleReviewSelection(nodeId) {
  const selected = store.toggleReviewCart(nodeId);
  const node = store.getNode(nodeId);
  if (node) {
    setStatus(
      selected
        ? `Added to review cart: ${node.title}${!demoMode && store.expansionPools.size ? " — click Retune to my vibe to steer the graph." : ""}`
        : `Removed from review cart: ${node.title}`,
    );
  }
  clearError();
  renderApp();
}

function renderApp() {
  const snapshot = store.snapshot();
  const selectedNode = snapshot.selectedNodeId ? store.getNode(snapshot.selectedNodeId) : null;
  const reviewNodes = store.getReviewCartNodes();

  updateGraphPanelHeight(snapshot.nodes.length);
  renderer.render(snapshot);
  updateLayoutControls(snapshot.nodes);
  updateDiscoveryBar(snapshot);

  elements.graphEmpty.hidden = snapshot.nodes.length > 0;
  elements.graphSummary.textContent = snapshot.nodes.length
    ? `${snapshot.nodes.length} node${snapshot.nodes.length === 1 ? "" : "s"} • ${snapshot.links.length} link${snapshot.links.length === 1 ? "" : "s"}`
    : "No graph loaded";

  const canStoreExpand = selectedNode ? store.canExpand(selectedNode.paperId) : false;
  const demoExpandable = Boolean(demoMode && canStoreExpand && selectedNode && hasPrebakedExpansion(activeDemoSnapshot, selectedNode.paperId));
  const expandLocked = Boolean(demoMode && canStoreExpand && !demoExpandable);

  sidecar.render(selectedNode, {
    canExpand: demoMode ? demoExpandable : canStoreExpand,
    expandLocked,
    demoExpandable,
    demoMode,
    vibeMeta: selectedNode ? store.getVibeMeta(selectedNode.paperId) : null,
    snippetsState: selectedNode ? snippetStateByPaperId.get(selectedNode.paperId) || null : null,
    onLoadSeed: (paperId) => loadSeedPaper(paperId),
  });

  reviewCart.render(reviewNodes, { exportLocked: demoMode });
  zoteroCart.render();
  renderNotices(snapshot.notices);
}

function updateDiscoveryBar(snapshot) {
  if (!elements.discoveryBar) return;
  const visible = !demoMode && Boolean(snapshot.seedPaperId);
  elements.discoveryBar.hidden = !visible;
  if (!visible) return;

  let totalPool = 0;
  for (const pool of store.expansionPools.values()) {
    totalPool += pool.citations.length + pool.references.length;
  }
  const radioCount = store.radioCandidates.length;

  if (elements.retuneVibeBtn) {
    const hasTaste = snapshot.reviewCount > 0 || snapshot.dismissedCount > 0;
    elements.retuneVibeBtn.hidden = !hasTaste && !snapshot.vibeDirty;
    elements.retuneVibeBtn.classList.toggle("is-dirty", Boolean(snapshot.vibeDirty));
    const parts = [];
    if (snapshot.reviewCount > 0) parts.push(`${snapshot.reviewCount} saved`);
    if (snapshot.dismissedCount > 0) parts.push(`${snapshot.dismissedCount} dismissed`);
    elements.retuneVibeBtn.textContent = parts.length
      ? `Retune to my vibe (${parts.join(", ")})`
      : "Retune to my vibe";
  }

  if (elements.paperRadioBtn) {
    elements.paperRadioBtn.disabled = radioLoading;
    elements.paperRadioBtn.textContent = radioLoading
      ? "Tuning Paper Radio..."
      : radioCount > 0
        ? `Refresh Paper Radio (${radioCount} cousins)`
        : "Paper Radio (unlinked cousins)";
  }

  if (elements.analyzeStancesBtn) {
    elements.analyzeStancesBtn.disabled = stancesLoading || totalPool === 0;
    elements.analyzeStancesBtn.textContent = stancesLoading
      ? "Analyzing stances..."
      : store.stances.size > 0
        ? `Stances analyzed (${store.stances.size})`
        : "Analyze stances";
  }

  if (elements.fetchSliceBtn) {
    const windowParam = buildS2YearParam(getSelectedYearWindow(), store.getNode(store.seedPaperId)?.year);
    elements.fetchSliceBtn.hidden = !windowParam;
    elements.fetchSliceBtn.disabled = sliceLoading;
    elements.fetchSliceBtn.textContent = sliceLoading
      ? "Fetching slice..."
      : `Fetch ${windowParam} citations`;
  }

  if (elements.poolSummary) {
    const summaryParts = [];
    if (totalPool > 0) summaryParts.push(`Pool: ${totalPool} candidates`);
    if (store.vectors.size > 0) summaryParts.push(`${store.vectors.size} SPECTER2 vectors`);
    if (radioCount > 0) summaryParts.push(`${radioCount} Radio cousins`);
    elements.poolSummary.textContent = summaryParts.join(" · ");
  }
}

function updateGraphPanelHeight(nodeCount) {
  if (!elements.graphPanel) return;
  const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 1280;
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 800;
  const nextHeight = computeGraphPanelHeight(nodeCount, {
    viewportWidth,
    viewportHeight,
  });
  elements.graphPanel.style.height = `${nextHeight}px`;
}

function updateFooterYear() {
  if (!elements.copyrightText) return;
  const yearLabel = $current_year <= COPYRIGHT_START_YEAR
    ? String(COPYRIGHT_START_YEAR)
    : `${COPYRIGHT_START_YEAR}-${$current_year}`;
  elements.copyrightText.textContent = `Copyright ${yearLabel} Avi Mahajan`;
}

function toggleLayoutMode() {
  const nextMode = renderer.getLayoutMode() === "year" ? "force" : "year";
  const changed = renderer.setLayoutMode(nextMode);
  if (!changed) return;

  setStatus(
    nextMode === "year"
      ? "Year layout enabled (older papers left, newer papers right)."
      : "Free layout enabled.",
  );
  renderApp();
}

function updateLayoutControls(nodes) {
  const mode = renderer.getLayoutMode();
  const metadata = renderer.getLayoutMetadata();
  const yearRange = metadata?.yearRange;
  const barsEnabled = metadata?.yearBarsEnabled !== false;

  elements.layoutModeBtn.setAttribute("aria-pressed", String(mode === "year"));
  elements.layoutModeBtn.textContent = mode === "year" ? "Year Layout: On" : "Year Layout: Off";
  elements.yearBarsBtn.setAttribute("aria-pressed", String(barsEnabled));
  elements.yearBarsBtn.textContent = barsEnabled ? "Year Bars: On" : "Year Bars: Off";
  elements.expansionCountInput.value = String(getSelectedExpansionCount());

  if (mode === "year") {
    if (yearRange?.minYear != null && yearRange?.maxYear != null) {
      const suffix = yearRange.minYear === yearRange.maxYear
        ? ` (${yearRange.minYear})`
        : ` (${yearRange.minYear} → ${yearRange.maxYear})`;
      elements.layoutHint.textContent = `Older ← Year → Newer${suffix}`;
    } else if ((nodes || []).length > 0) {
      elements.layoutHint.textContent = "Older ← Year → Newer (waiting for year data)";
    } else {
      elements.layoutHint.textContent = "Older ← Year → Newer";
    }
  } else {
    elements.layoutHint.textContent = "Free force layout";
  }
}

function getSelectedVibeMode() {
  return elements.expansionModeSelect?.value || VIBE_MODE_BALANCED;
}

function getSelectedFocusFilter() {
  return elements.focusFilterSelect?.value || FOCUS_ALL;
}

function getSelectedYearWindow() {
  return elements.yearWindowSelect?.value || "";
}

function computeLocalYearRange(windowKey, seedYear) {
  const nowYear = new Date().getUTCFullYear();
  if (windowKey === "recent2") return { minYear: nowYear - 2, maxYear: nowYear + 1 };
  if (windowKey === "recent5") return { minYear: nowYear - 5, maxYear: nowYear + 1 };
  if (windowKey === "early3" && Number.isInteger(seedYear)) {
    return { minYear: seedYear, maxYear: seedYear + 3 };
  }
  return null;
}

function buildS2YearParam(windowKey, seedYear) {
  const range = computeLocalYearRange(windowKey, seedYear);
  if (!range) return "";
  return `${range.minYear}:${range.maxYear}`;
}

function getSelectedExpansionCount() {
  return normalizeExpansionCount(elements.expansionCountInput?.value, {
    fallback: DEFAULT_EXPANSION_PAPERS_PER_SIDE,
    max: 100,
  });
}

function toggleYearBars() {
  const nextEnabled = !renderer.getYearBarsEnabled();
  const changed = renderer.setYearBarsEnabled(nextEnabled);
  if (!changed) return;

  setStatus(nextEnabled ? "Year bar histogram enabled." : "Year bar histogram hidden.");
  clearError();
  renderApp();
}

function renderNotices(notices) {
  elements.globalNotices.replaceChildren();
  const nextKeys = new Set();

  for (const notice of notices) {
    const key = `${notice.sourcePaperId || ""}:${notice.kind || ""}:${notice.message || ""}`;
    nextKeys.add(key);

    const span = document.createElement("span");
    span.textContent = notice.message;
    elements.globalNotices.append(span);

    if (!lastNoticeKeys.has(key) && notice.message) {
      hoverTip.show(notice.message, { tone: "notice", autoHideMs: 3600 });
    }
  }
  lastNoticeKeys = nextKeys;
}

function setStatus(message) {
  const text = String(message || "");
  searchBar.setStatus(text);
  if (!text.trim()) {
    hoverTip.clear({ tone: "status" });
    return;
  }
  hoverTip.show(text, { tone: "status", autoHideMs: inferStatusHideMs(text) });
}

function setError(message) {
  const text = String(message || "");
  searchBar.setError(text);
  if (!text.trim()) {
    hoverTip.clear({ tone: "error" });
    return;
  }
  hoverTip.show(text, { tone: "error", autoHideMs: 4200 });
}

function clearError() {
  searchBar.clearError();
  hoverTip.clear({ tone: "error" });
}

function inferStatusHideMs(message) {
  const text = String(message || "");
  if (/^(Loading|Bootstrapping|Expanding|Preparing|Searching|Fetching|Tuning|Analyzing)\b/i.test(text)) {
    return 0;
  }
  if (/already expanded|already in progress|unavailable|truncated/i.test(text)) {
    return 3200;
  }
  return 2400;
}
