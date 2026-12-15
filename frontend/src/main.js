import { createApiClient } from "./apiClient.js";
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
import { normalizeCitationBatch, normalizeReferenceBatch, toPaperNode } from "./graph/normalize.js";
import { createReviewExporter } from './review/export.js';
import { formatErrorMessage } from './shared/errors.js';
import {
  EXPANSION_MODE_RELEVANCE,
  getExpansionModeLabel,
  selectCandidatesForMode,
} from "./graph/rank.js";
import { createGraphRenderer } from "./graph/graphRenderer.js";
import { createHoverTip } from "./shared/hoverTip.js";
import { createSearchBar } from "./graph/searchBar.js";
import { createSidecar } from "./graph/sidecar.js";
import { createReviewCart } from "./review/reviewCart.js";
import { createZoteroCartSaver } from "./review/zoteroCart.js";
import { onZoteroChange, signInToZotero, zoteroStatus } from "./shared/zoteroAccount.js";

const EXPANSION_LIMIT = 100;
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
  expansionCountInput: document.querySelector("#expansion-count-input"),
  layoutHint: document.querySelector("#layout-hint"),
  sidecarEmpty: document.querySelector("#sidecar-empty"),
  sidecarContent: document.querySelector("#sidecar-content"),
  sidecarTitle: document.querySelector("#sidecar-title"),
  sidecarMeta: document.querySelector("#sidecar-meta"),
  sidecarAuthors: document.querySelector("#sidecar-authors"),
  sidecarAbstract: document.querySelector("#sidecar-abstract"),
  sidecarExpandBtn: document.querySelector("#sidecar-expand-btn"),
  sidecarReviewBtn: document.querySelector("#sidecar-review-btn"),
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
  onSubmit: loadSeedPaper,
});

const hoverTip = createHoverTip({
  tipEl: elements.hoverTip,
});

const sidecar = createSidecar({
  emptyEl: elements.sidecarEmpty,
  contentEl: elements.sidecarContent,
  titleEl: elements.sidecarTitle,
  metaEl: elements.sidecarMeta,
  authorsEl: elements.sidecarAuthors,
  abstractEl: elements.sidecarAbstract,
  expandBtnEl: elements.sidecarExpandBtn,
  reviewBtnEl: elements.sidecarReviewBtn,
  sourceLinkEl: elements.sidecarSourceLink,
  stateEl: elements.sidecarState,
  onExpand: expandNode,
  onToggleReview: toggleReviewSelection,
});

const reviewCart = createReviewCart({
  countEl: elements.reviewCount,
  listEl: elements.reviewList,
  exportBibtexBtnEl: elements.exportBibtexBtn,
  exportIdentifiersBtnEl: elements.exportIdentifiersBtn,
  exportSortEl: elements.exportSortSelect,
  onExportBibtex: options => {
    if (demoMode) {
      setError("Sign in with an approved Zotero account to export BibTeX.");
      return;
    }
    return exportReview("bibtex", options);
  },
  onExportIdentifiers: options => {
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

  if (elements.demoBar) {
    elements.demoBar.hidden = !demoMode;
  }
  if (elements.demoSignInBtn) {
    const canSignIn = Boolean(status?.configured);
    elements.demoSignInBtn.hidden = Boolean(status?.connected);
    elements.demoSignInBtn.disabled = !canSignIn;
    elements.demoSignInBtn.title = !canSignIn ? "Zotero sign-in is not set up on this server." : "";
  }
  if (elements.reviewDemoNote) {
    elements.reviewDemoNote.hidden = !demoMode;
  }

  searchBar.setLocked(demoMode, {
    placeholder: "Sign in with an approved Zotero account to load any DOI, arXiv, PMID, or NBER paper",
    buttonLabel: "Sign in to search",
  });

  if (elements.expansionModeSelect) {
    elements.expansionModeSelect.disabled = demoMode;
    elements.expansionModeSelect.title = demoMode ? "Sign in with an approved account to change live expansion mode." : "";
  }
  if (elements.expansionCountInput) {
    elements.expansionCountInput.disabled = demoMode;
    elements.expansionCountInput.title = demoMode ? "Sign in with an approved account to change live expansion size." : "";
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
      setStatus("Signed in. Live paper search, full graph expansion, and exports are unlocked.");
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
elements.expansionModeSelect.addEventListener("change", handleExpansionModeChange);
elements.expansionCountInput.addEventListener("change", handleExpansionCountChange);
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
    renderApp();
    setStatus("Loaded seed paper. Building the first-hop citation neighborhood...");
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
  setStatus("Node selected. Review the abstract, then click Expand Node to expand.");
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

  // Skip if we already have an abstract or previously completed a details fetch
  // for this node in the current session.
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
        setStatus("Node details loaded. Click Expand Node when you want to expand.");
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
    setStatus(node.state === "expanded" ? "Node already expanded in MVP (no refetch)." : "Node expansion already in progress.");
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
    const mergedCandidates = [...topCitations, ...topReferences];
    store.mergeExpansion(nodeId, mergedCandidates);
    setStatus(`Demo expansion complete: added ${topCitations.length} citing and ${topReferences.length} referenced papers.`);
    renderApp();
    return;
  }

  store.setNodeState(nodeId, "loading");
  store.setSelectedNode(nodeId);
  clearError();
  setStatus(
    isBootstrap && node.isRoot
      ? `Bootstrapping ${node.title} with a denser first-hop neighborhood...`
      : `Expanding ${node.title}...`,
  );
  renderApp();

  try {
    const expansionMode = getSelectedExpansionMode();
    const { citations, references } = await api.fetchExpansion(nodeId, {
      limit: EXPANSION_LIMIT,
      offset: 0,
    });
    if (requestId != null && requestId !== activeSeedRequestId) {
      return;
    }

    const citationBatch = normalizeCitationBatch(nodeId, citations);
    const referenceBatch = normalizeReferenceBatch(nodeId, references);
    const selectionLimit = normalizeExpansionCount(topNPerSide ?? getSelectedExpansionCount(), {
      fallback: DEFAULT_EXPANSION_PAPERS_PER_SIDE,
      max: EXPANSION_LIMIT,
    });

    const topCitations = selectCandidatesForMode(citationBatch.candidates, selectionLimit, {
      mode: expansionMode,
    });
    const topReferences = selectCandidatesForMode(referenceBatch.candidates, selectionLimit, {
      mode: expansionMode,
    });
    const mergedCandidates = [...topCitations, ...topReferences];

    store.mergeExpansion(nodeId, mergedCandidates);
    store.setExpansionNotice(nodeId, {
      citationsTruncated: citationBatch.truncated,
      referencesTruncated: referenceBatch.truncated,
    });

    if (mergedCandidates.length === 0) {
      setStatus("Expansion completed, but no eligible citation/reference nodes were returned for rendering.");
    } else {
      setStatus(
        `${isBootstrap ? "Bootstrap " : ""}${getExpansionModeLabel(expansionMode)} expansion complete: added up to ${topCitations.length} citation nodes and ${topReferences.length} reference nodes.`,
      );
    }
  } catch (error) {
    if (requestId != null && requestId !== activeSeedRequestId) {
      return;
    }
    store.setNodeState(nodeId, "error", { errorMessage: formatErrorMessage(error) });
    setError(formatErrorMessage(error));
    setStatus("");
  }

  renderApp();
}

function toggleReviewSelection(nodeId) {
  const selected = store.toggleReviewCart(nodeId);
  const node = store.getNode(nodeId);
  if (node) {
    setStatus(selected ? `Added to review cart: ${node.title}` : `Removed from review cart: ${node.title}`);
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
  });

  reviewCart.render(reviewNodes, { exportLocked: demoMode });
  zoteroCart.render();
  renderNotices(snapshot.notices);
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

function handleExpansionModeChange() {
  const mode = getSelectedExpansionMode();
  setStatus(`${getExpansionModeLabel(mode)} mode selected. Future expansions will use this strategy.`);
  clearError();
}

function handleExpansionCountChange() {
  const count = getSelectedExpansionCount();
  elements.expansionCountInput.value = String(count);
  setStatus(`Future expansions will keep up to ${count} papers per side.`);
  clearError();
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

function getSelectedExpansionMode() {
  const raw = elements.expansionModeSelect?.value;
  return raw || EXPANSION_MODE_RELEVANCE;
}

function getSelectedExpansionCount() {
  return normalizeExpansionCount(elements.expansionCountInput?.value, {
    fallback: DEFAULT_EXPANSION_PAPERS_PER_SIDE,
    max: EXPANSION_LIMIT,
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
  if (/^(Loading|Bootstrapping|Expanding|Preparing)\b/i.test(text)) {
    return 0;
  }
  if (/already expanded|already in progress|unavailable|truncated/i.test(text)) {
    return 3200;
  }
  return 2400;
}
