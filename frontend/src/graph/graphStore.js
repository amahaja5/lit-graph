import { candidateToGraphLink, candidateToPaperNode } from "./normalize.js";
import { buildRocchioVibeVector, decodeUnitVector } from "./vibeRank.js";

export class GraphStore {
  constructor() {
    this.reset();
  }

  reset() {
    this.nodes = new Map();
    this.links = [];
    this.linkIds = new Set();
    this.selectedNodeId = null;
    this.reviewCart = new Set();
    this.seedPaperId = null;
    this.notices = [];
    this.expansionPools = new Map();
    this.radioSourceId = null;
    this.radioCandidates = [];
    this.vectors = new Map();
    this.dismissedIds = new Set();
    this.stances = new Map();
    this.vibeMeta = new Map();
    this.vibeDirty = false;
  }

  setRoot(rootNode) {
    if (!rootNode?.paperId) {
      throw new Error("Root node requires a paperId");
    }
    this.reset();
    const node = this.upsertNode({
      ...rootNode,
      state: rootNode.state || "unexplored",
      isRoot: true,
      isSelected: true,
      isInReviewCart: false,
      errorMessage: null,
    });
    this.seedPaperId = node.paperId;
    this.selectedNodeId = node.paperId;
    return node;
  }

  upsertNode(nodeLike) {
    if (!nodeLike?.paperId) return null;
    const id = nodeLike.paperId;
    const existing = this.nodes.get(id);
    const merged = existing
      ? {
          ...existing,
          ...nodeLike,
          paperId: id,
          id,
          isRoot: Boolean(existing.isRoot || nodeLike.isRoot),
          isSelected: this.selectedNodeId === id,
          isInReviewCart: this.reviewCart.has(id),
          errorMessage: nodeLike.errorMessage ?? existing.errorMessage ?? null,
        }
      : {
          id,
          paperId: id,
          title: nodeLike.title || "Untitled paper",
          year: nodeLike.year ?? null,
          abstract: nodeLike.abstract ?? null,
          authors: Array.isArray(nodeLike.authors) ? nodeLike.authors : [],
          citationCount: Number(nodeLike.citationCount) || 0,
          influentialCitationCount: Number(nodeLike.influentialCitationCount) || 0,
          referenceCount: Number(nodeLike.referenceCount) || 0,
          url: nodeLike.url ?? null,
          venue: nodeLike.venue ?? null,
          state: nodeLike.state || "unexplored",
          isRoot: Boolean(nodeLike.isRoot),
          isSelected: this.selectedNodeId === id,
          isInReviewCart: this.reviewCart.has(id),
          errorMessage: nodeLike.errorMessage ?? null,
        };

    this.nodes.set(id, merged);
    return merged;
  }

  getNode(nodeId) {
    return this.nodes.get(nodeId) || null;
  }

  getNodes() {
    return [...this.nodes.values()];
  }

  getLinks() {
    return [...this.links];
  }

  setSelectedNode(nodeId) {
    if (nodeId != null && !this.nodes.has(nodeId)) return null;
    this.selectedNodeId = nodeId;
    for (const [id, node] of this.nodes.entries()) {
      node.isSelected = id === nodeId;
    }
    return this.getNode(nodeId);
  }

  canExpand(nodeId) {
    const node = this.getNode(nodeId);
    if (!node) return false;
    return node.state === "unexplored" || node.state === "error";
  }

  setNodeState(nodeId, state, { errorMessage = null } = {}) {
    const node = this.getNode(nodeId);
    if (!node) return null;
    node.state = state;
    node.errorMessage = errorMessage;
    return node;
  }

  mergeExpansion(sourcePaperId, candidates) {
    let nodesAdded = 0;
    let linksAdded = 0;

    for (const candidate of candidates) {
      const targetNode = candidateToPaperNode(candidate);
      if (!targetNode) continue;
      const existed = this.nodes.has(targetNode.paperId);
      this.upsertNode(targetNode);
      if (!existed) nodesAdded += 1;

      const link = candidateToGraphLink(candidate);
      if (!link || this.linkIds.has(link.id)) continue;
      this.linkIds.add(link.id);
      this.links.push(link);
      linksAdded += 1;
    }

    const sourceNode = this.getNode(sourcePaperId);
    if (sourceNode && sourceNode.state === "loading") {
      sourceNode.state = "expanded";
      sourceNode.errorMessage = null;
    }

    return { nodesAdded, linksAdded };
  }

  setExpansionNotice(sourcePaperId, { citationsTruncated = false, referencesTruncated = false } = {}) {
    this.notices = this.notices.filter((notice) => notice.sourcePaperId !== sourcePaperId);
    if (!citationsTruncated && !referencesTruncated) return;

    const pieces = [];
    if (citationsTruncated) pieces.push("citations");
    if (referencesTruncated) pieces.push("references");
    this.notices.push({
      sourcePaperId,
      kind: "truncation",
      message: `Expansion for ${sourcePaperId} was truncated to the first page for ${pieces.join(" and ")}.`,
    });
  }

  getNotices() {
    return [...this.notices];
  }

  toggleReviewCart(nodeId) {
    const node = this.getNode(nodeId);
    if (!node) return false;

    if (this.reviewCart.has(nodeId)) {
      this.reviewCart.delete(nodeId);
      node.isInReviewCart = false;
      this.vibeDirty = true;
      return false;
    }

    this.reviewCart.add(nodeId);
    node.isInReviewCart = true;
    this.dismissedIds.delete(nodeId);
    this.vibeDirty = true;
    return true;
  }

  setExpansionPool(sourcePaperId, { citations = [], references = [], window = "" } = {}) {
    if (!sourcePaperId) return;
    this.expansionPools.set(sourcePaperId, {
      citations: dedupeCandidates(citations),
      references: dedupeCandidates(references),
      window,
    });
  }

  mergeExpansionPool(sourcePaperId, { citations = [], references = [], window } = {}) {
    if (!sourcePaperId) return;
    const existing = this.expansionPools.get(sourcePaperId) || { citations: [], references: [], window: "" };
    this.expansionPools.set(sourcePaperId, {
      citations: dedupeCandidates([...existing.citations, ...citations]),
      references: dedupeCandidates([...existing.references, ...references]),
      window: window ?? existing.window,
    });
  }

  getExpansionPool(sourcePaperId) {
    return this.expansionPools.get(sourcePaperId) || null;
  }

  setRadioCandidates(sourcePaperId, candidates = []) {
    this.radioSourceId = sourcePaperId || this.seedPaperId;
    this.radioCandidates = dedupeCandidates(candidates);
  }

  setVectors(encodedVectorMap = {}) {
    if (!encodedVectorMap || typeof encodedVectorMap !== "object") return 0;
    let added = 0;
    for (const [paperId, base64] of Object.entries(encodedVectorMap)) {
      const vec = decodeUnitVector(base64);
      if (!vec) continue;
      this.vectors.set(paperId, vec);
      added += 1;
    }
    return added;
  }

  setStances(stanceMap = {}) {
    if (!stanceMap || typeof stanceMap !== "object") return;
    for (const [paperId, entry] of Object.entries(stanceMap)) {
      if (entry && typeof entry.stance === "string") {
        this.stances.set(paperId, entry);
      }
    }
  }

  dismissNode(nodeId) {
    if (!nodeId || nodeId === this.seedPaperId) return false;
    this.dismissedIds.add(nodeId);
    this.reviewCart.delete(nodeId);
    const node = this.getNode(nodeId);
    if (node) node.isInReviewCart = false;
    if (this.selectedNodeId === nodeId) {
      this.setSelectedNode(this.seedPaperId);
    }
    this.vibeDirty = true;
    return true;
  }

  clearDismissed() {
    if (!this.dismissedIds.size) return;
    this.dismissedIds.clear();
    this.vibeDirty = true;
  }

  getVibeMeta(nodeId) {
    return this.vibeMeta.get(nodeId) || null;
  }

  getVibeContext() {
    const seedPaper = this.seedPaperId ? this.getNode(this.seedPaperId) : null;
    const seedVector = this.seedPaperId ? this.vectors.get(this.seedPaperId) || null : null;
    const positiveVectors = [...this.reviewCart]
      .filter((id) => id !== this.seedPaperId)
      .map((id) => this.vectors.get(id))
      .filter(Boolean);
    const negativeVectors = [...this.dismissedIds]
      .map((id) => this.vectors.get(id))
      .filter(Boolean);

    const vibeVector = buildRocchioVibeVector({ seedVector, positiveVectors, negativeVectors });

    const sessionLinkCounts = new Map();
    for (const pool of this.expansionPools.values()) {
      for (const cand of [...pool.citations, ...pool.references]) {
        const id = cand?.targetPaper?.paperId;
        if (!id) continue;
        sessionLinkCounts.set(id, (sessionLinkCounts.get(id) || 0) + 1);
      }
    }

    return {
      seedPaper,
      vibeVector,
      vectors: this.vectors,
      dismissedIds: this.dismissedIds,
      stances: this.stances,
      sessionLinkCounts,
      positiveCount: positiveVectors.length,
      negativeCount: negativeVectors.length,
    };
  }

  reprojectFromPools({ selectCandidates, selectRadio } = {}) {
    if (!this.seedPaperId) return { nodesCount: 0, linksCount: 0 };
    const previousNodes = new Map(this.nodes);
    const previousLinks = [...this.links];
    const seedNode = previousNodes.get(this.seedPaperId);
    if (!seedNode) return { nodesCount: 0, linksCount: 0 };

    const pinnedIds = new Set([this.seedPaperId]);
    for (const [id, node] of previousNodes.entries()) {
      if (node.state === "expanded" || this.reviewCart.has(id)) {
        if (!this.dismissedIds.has(id)) pinnedIds.add(id);
      }
    }
    if (this.selectedNodeId && !this.dismissedIds.has(this.selectedNodeId) && previousNodes.has(this.selectedNodeId)) {
      pinnedIds.add(this.selectedNodeId);
    }

    const vibeContext = this.getVibeContext();
    this.nodes = new Map();
    this.links = [];
    this.linkIds = new Set();
    this.vibeMeta = new Map();

    // Restore seed and pinned nodes (preserving hydrated abstracts & expanded state).
    for (const id of pinnedIds) {
      const prev = previousNodes.get(id);
      if (prev) this.upsertNode({ ...prev });
    }

    const applyCandidates = (sourceId, list) => {
      for (const cand of list) {
        const targetNode = candidateToPaperNode(cand);
        if (!targetNode || this.dismissedIds.has(targetNode.paperId)) continue;
        const prev = previousNodes.get(targetNode.paperId);
        const merged = prev
          ? {
              ...targetNode,
              abstract: prev.abstract || targetNode.abstract,
              tldr: prev.tldr || targetNode.tldr,
              state: prev.state,
              isRoot: prev.isRoot,
              errorMessage: prev.errorMessage,
            }
          : targetNode;
        this.upsertNode(merged);
        if (cand.vibeMeta) {
          this.vibeMeta.set(targetNode.paperId, cand.vibeMeta);
        }
        const link = candidateToGraphLink({ ...cand, sourcePaperId: sourceId });
        if (link && !this.linkIds.has(link.id)) {
          this.linkIds.add(link.id);
          this.links.push(link);
        }
      }
    };

    for (const [sourceId, pool] of this.expansionPools.entries()) {
      if (!this.nodes.has(sourceId)) continue;
      const pickedCitations = selectCandidates ? selectCandidates(pool.citations, "citation", vibeContext, sourceId) : pool.citations;
      const pickedReferences = selectCandidates ? selectCandidates(pool.references, "reference", vibeContext, sourceId) : pool.references;
      applyCandidates(sourceId, [...pickedCitations, ...pickedReferences]);
    }

    if (this.radioCandidates.length && this.radioSourceId && this.nodes.has(this.radioSourceId)) {
      const pickedRadio = selectRadio ? selectRadio(this.radioCandidates, vibeContext, this.radioSourceId) : this.radioCandidates;
      applyCandidates(this.radioSourceId, pickedRadio);
    }

    // Preserve links connecting pinned nodes even if a pinned paper isn't in the current top-N slice.
    for (const link of previousLinks) {
      if (this.nodes.has(link.source) && this.nodes.has(link.target) && !this.linkIds.has(link.id)) {
        this.linkIds.add(link.id);
        this.links.push(link);
      }
    }

    if (this.selectedNodeId && !this.nodes.has(this.selectedNodeId)) {
      this.setSelectedNode(this.seedPaperId);
    } else if (this.selectedNodeId) {
      this.setSelectedNode(this.selectedNodeId);
    }

    this.vibeDirty = false;
    return { nodesCount: this.nodes.size, linksCount: this.links.length };
  }

  getReviewCartNodes() {
    return [...this.reviewCart]
      .map((id) => this.getNode(id))
      .filter(Boolean)
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  toReviewExport() {
    const selectedPaperIds = [...this.reviewCart].sort();
    const selectedSet = new Set(selectedPaperIds);
    const papers = selectedPaperIds
      .map((paperId) => this.getNode(paperId))
      .filter(Boolean)
      .map((node) => ({
        paperId: node.paperId,
        title: node.title,
        year: node.year,
        abstract: node.abstract,
        authors: node.authors,
        citationCount: node.citationCount,
        influentialCitationCount: node.influentialCitationCount,
        referenceCount: node.referenceCount,
        url: node.url,
        venue: node.venue,
      }));

    const links = this.links.filter((link) => selectedSet.has(link.source) || selectedSet.has(link.target));

    return {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      seedPaperId: this.seedPaperId,
      selectedPaperIds,
      papers,
      links,
    };
  }

  snapshot() {
    return {
      nodes: this.getNodes(),
      links: this.getLinks(),
      selectedNodeId: this.selectedNodeId,
      reviewCount: this.reviewCart.size,
      dismissedCount: this.dismissedIds.size,
      vibeDirty: this.vibeDirty,
      notices: this.getNotices(),
      seedPaperId: this.seedPaperId,
    };
  }
}

function dedupeCandidates(list) {
  const out = [];
  const seen = new Set();
  for (const cand of Array.isArray(list) ? list : []) {
    const id = cand?.targetPaper?.paperId;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(cand);
  }
  return out;
}
