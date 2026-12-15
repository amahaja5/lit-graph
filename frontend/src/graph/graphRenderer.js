import * as d3 from "https://cdn.jsdelivr.net/npm/d3@7/+esm";
import { buildYearHistogram, buildYearLayout, hasValidYear, yearToX } from "./yearLayout.js";

const STATE_COLORS = {
  unexplored: "#7b8794",
  loading: "#d97706",
  expanded: "#0069e0",
  error: "#b91c1c",
};

const ROOT_COLOR = "#cc2936";
const LAYOUT_MODE_FORCE = "force";
const LAYOUT_MODE_YEAR = "year";
const LINK_DISTANCE = 76;
const LINK_STRENGTH = 0.16;
const DEFAULT_CHARGE = -95;
const ROOT_CHARGE = -150;
const COLLIDE_PADDING = 5;
const CENTERING_X_STRENGTH = 0.18;
const CENTERING_Y_STRENGTH = 0.14;

export function createGraphRenderer({
  svgEl,
  onNodeClick,
  onNodeHover,
  initialLayoutMode = LAYOUT_MODE_YEAR,
  initialYearBarsEnabled = true,
} = {}) {
  if (!svgEl) throw new Error("svgEl is required");

  const svg = d3.select(svgEl);
  let width = Math.max(640, svgEl.clientWidth || 640);
  let height = Math.max(360, svgEl.clientHeight || 360);
  let layoutMode = normalizeLayoutMode(initialLayoutMode);
  let currentYearRange = null;
  let currentYearLayout = null;
  let columnTargetY = new Map();
  let hiddenLabelIds = new Set();
  let labelCharBudgets = new Map();
  let yearBarsEnabled = Boolean(initialYearBarsEnabled);

  svg.attr("viewBox", `0 0 ${width} ${height}`);

  const defs = svg.append("defs");
  defs
    .append("marker")
    .attr("id", "arrowhead")
    .attr("viewBox", "0 -4 8 8")
    .attr("refX", 13)
    .attr("refY", 0)
    .attr("markerWidth", 5)
    .attr("markerHeight", 5)
    .attr("orient", "auto")
    .append("path")
    .attr("d", "M0,-3.5L8,0L0,3.5")
    .attr("fill", "#c0c7d1");

  defs
    .append("marker")
    .attr("id", "arrowhead-highlight")
    .attr("viewBox", "0 -4 8 8")
    .attr("refX", 13)
    .attr("refY", 0)
    .attr("markerWidth", 5.5)
    .attr("markerHeight", 5.5)
    .attr("orient", "auto")
    .append("path")
    .attr("d", "M0,-3.5L8,0L0,3.5")
    .attr("fill", "#0069e0");

  const zoomLayer = svg.append("g").attr("class", "zoom-layer");
  const barLayer = zoomLayer.append("g").attr("class", "year-bars");
  const guideLayer = zoomLayer.append("g").attr("class", "year-guides");
  const linkLayer = zoomLayer.append("g").attr("class", "links");
  const nodeLayer = zoomLayer.append("g").attr("class", "nodes");
  const calloutLayer = zoomLayer.append("g").attr("class", "hover-callout-layer");

  const zoom = d3
    .zoom()
    .scaleExtent([0.35, 3.5])
    .on("zoom", (event) => {
      zoomLayer.attr("transform", event.transform);
    });

  svg.call(zoom);

  const simulation = d3
    .forceSimulation([])
    .force("link", d3.forceLink([]).id((d) => d.id).distance(LINK_DISTANCE).strength(LINK_STRENGTH))
    .force("charge", d3.forceManyBody().strength((d) => (d?.isRoot ? ROOT_CHARGE : DEFAULT_CHARGE)))
    .force("center", d3.forceCenter(width / 2, height / 2))
    .force("collide", d3.forceCollide((d) => radiusForNode(d) + COLLIDE_PADDING))
    .force("xpos", d3.forceX(width / 2).strength(CENTERING_X_STRENGTH))
    .force("ypos", d3.forceY(height / 2).strength(CENTERING_Y_STRENGTH));

  let simNodesById = new Map();
  let hoverNodeId = null;
  let selectedNodeId = null;
  let currentNodeSelection = nodeLayer.selectAll("g.node");
  let currentLinkSelection = linkLayer.selectAll("path.link-line");

  simulation.on("tick", () => {
    if (layoutMode === LAYOUT_MODE_YEAR && currentYearLayout) {
      const topBound = 36;
      const bottomBound = yearBarsEnabled ? height - 76 : height - 24;
      for (const node of simulation.nodes()) {
        if (node?.fx != null) continue;
        node.x = hasValidYear(node?.year)
          ? yearToX(node?.year, currentYearLayout, width)
          : unknownYearX(node, currentYearLayout, width);
        if (node.y != null) {
          node.y = Math.max(topBound, Math.min(bottomBound, node.y));
        }
      }
    }

    currentLinkSelection.attr("d", linkPath);
    currentNodeSelection.attr("transform", (d) => `translate(${d.x ?? width / 2},${d.y ?? height / 2})`);
    updateHoverCallout();
  });

  simulation.on("end", () => {
    recomputeLabelVisibility();
    updateClasses();
  });

  function render({ nodes = [], links = [], selectedNodeId: nextSelectedNodeId = null } = {}) {
    resizeIfNeeded();
    selectedNodeId = nextSelectedNodeId;

    const simNodes = materializeSimNodes(nodes);
    const simLinks = links.map((link) => ({ ...link }));

    simulation.nodes(simNodes);
    simulation.force("link").links(simLinks);
    simulation.force("collide").radius((d) => radiusForNode(d) + COLLIDE_PADDING);
    applyLayoutForces(simNodes);

    // Seed initial Y positions cleanly in Year mode so nodes settle cleanly without jumbling.
    if (layoutMode === LAYOUT_MODE_YEAR && currentYearLayout) {
      for (const node of simNodes) {
        if (node.fx == null) {
          node.x = hasValidYear(node?.year)
            ? yearToX(node?.year, currentYearLayout, width)
            : unknownYearX(node, currentYearLayout, width);
        }
        if (node.fy == null && columnTargetY.has(node.id)) {
          const targetY = columnTargetY.get(node.id);
          if (!Number.isFinite(node._seededY)) {
            node.y = targetY;
            node._seededY = 1;
          }
        }
      }
    }

    recomputeLabelVisibility();

    currentLinkSelection = linkLayer
      .selectAll("path.link-line")
      .data(simLinks, (d) => d.id)
      .join(
        (enter) => enter.append("path").attr("class", "link-line"),
        (update) => update,
        (exit) => exit.remove(),
      )
      .classed("is-related", (d) => d.relation === "related")
      .classed("is-highlighted", (d) => isLinkHighlighted(d))
      .classed("is-faded", (d) => isLinkFaded(d));

    currentNodeSelection = nodeLayer
      .selectAll("g.node")
      .data(simNodes, (d) => d.id)
      .join(
        (enter) => {
          const g = enter.append("g").attr("class", "node");
          g.append("circle").attr("class", "node-ring");
          g.append("circle").attr("class", "node-circle");
          g.append("text").attr("class", "node-label").attr("dy", "0.35em");
          return g;
        },
        (update) => update,
        (exit) => exit.remove(),
      );

    currentNodeSelection
      .on("click", (_event, d) => onNodeClick?.(toPublicNode(d)))
      .on("mouseenter", (_event, d) => {
        setHoveredNode(d.id);
        onNodeHover?.(toPublicNode(d));
      })
      .on("mouseleave", () => {
        setHoveredNode(null);
        onNodeHover?.(null);
      })
      .call(
        d3
          .drag()
          .on("start", dragStarted)
          .on("drag", dragged)
          .on("end", dragEnded),
      );

    currentNodeSelection
      .select("circle.node-ring")
      .attr("r", (d) => radiusForNode(d) + 3.5)
      .classed("is-root", (d) => Boolean(d.isRoot))
      .classed("is-cart", (d) => Boolean(d.isInReviewCart))
      .classed("is-visible", (d) => Boolean(d.isRoot || d.isInReviewCart));

    currentNodeSelection
      .select("circle.node-circle")
      .attr("r", (d) => radiusForNode(d))
      .attr("fill", (d) => colorForNode(d))
      .classed("is-root", (d) => Boolean(d.isRoot))
      .classed("is-selected", (d) => d.id === selectedNodeId)
      .classed("is-faded", (d) => isNodeFaded(d.id));

    currentNodeSelection
      .select("text.node-label")
      .attr("dx", (d) => radiusForNode(d) + 6)
      .text((d) => shortTitle(d.title, labelCharBudgets.get(d.id) ?? 22))
      .classed("is-root", (d) => Boolean(d.isRoot))
      .classed("is-selected", (d) => d.id === selectedNodeId)
      .classed("is-label-hidden", (d) => isLabelHidden(d))
      .classed("is-faded", (d) => isNodeFaded(d.id));

    simulation.alpha(0.55).restart();
    updateClasses();
    updateHoverCallout();
  }

  function materializeSimNodes(nodes) {
    const nextMap = new Map();
    const materialized = nodes.map((node) => {
      const existing = simNodesById.get(node.id);
      if (existing) {
        Object.assign(existing, node);
        nextMap.set(node.id, existing);
        return existing;
      }

      const fresh = {
        ...node,
        x: width / 2 + (Math.random() - 0.5) * 24,
        y: height / 2 + (Math.random() - 0.5) * 24,
      };
      nextMap.set(node.id, fresh);
      return fresh;
    });
    simNodesById = nextMap;
    return materialized;
  }

  function setHoveredNode(nodeId) {
    hoverNodeId = nodeId;
    updateClasses();
    updateHoverCallout();
  }

  function updateClasses() {
    currentLinkSelection
      .classed("is-related", (d) => d.relation === "related")
      .classed("is-highlighted", (d) => isLinkHighlighted(d))
      .classed("is-faded", (d) => isLinkFaded(d))
      .attr("marker-end", (d) => {
        if (d.relation === "related") return null;
        return isLinkHighlighted(d) ? "url(#arrowhead-highlight)" : "url(#arrowhead)";
      });

    currentNodeSelection
      .select("circle.node-circle")
      .classed("is-selected", (d) => d.id === selectedNodeId)
      .classed("is-hovered", (d) => d.id === hoverNodeId)
      .classed("is-faded", (d) => isNodeFaded(d.id));

    currentNodeSelection
      .select("circle.node-ring")
      .classed("is-faded", (d) => isNodeFaded(d.id));

    currentNodeSelection
      .select("text.node-label")
      .classed("is-selected", (d) => d.id === selectedNodeId)
      .classed("is-label-hidden", (d) => isLabelHidden(d))
      .classed("is-faded", (d) => isNodeFaded(d.id));
  }

  function updateHoverCallout() {
    calloutLayer.selectAll("*").remove();
    const focusId = hoverNodeId;
    if (!focusId) return;
    const node = simNodesById.get(focusId);
    if (!node || !Number.isFinite(node.x) || !Number.isFinite(node.y)) return;

    const titleText = shortTitle(node.title, 62);
    const firstAuthor = Array.isArray(node.authors) && node.authors.length
      ? `${node.authors[0].name}${node.authors.length > 1 ? " et al." : ""}`
      : "";
    const metaText = [
      firstAuthor,
      node.year ?? null,
      Number.isFinite(node.citationCount) ? `${node.citationCount.toLocaleString()} cites` : null,
    ].filter(Boolean).join(" · ");

    const approxWidth = Math.max(titleText.length * 6.4, metaText.length * 5.6) + 22;
    const pillW = Math.min(Math.max(140, approxWidth), Math.max(220, width - 24));
    const pillH = metaText ? 42 : 26;
    const r = radiusForNode(node);

    let px = node.x - pillW / 2;
    px = Math.max(10, Math.min(width - pillW - 10, px));
    let py = node.y - r - pillH - 10;
    if (py < 24) py = node.y + r + 10;

    const g = calloutLayer.append("g").attr("class", "hover-callout").attr("transform", `translate(${px},${py})`);
    g.append("rect")
      .attr("class", "hover-callout-bg")
      .attr("width", pillW)
      .attr("height", pillH)
      .attr("rx", 6)
      .attr("ry", 6);
    g.append("text")
      .attr("class", "hover-callout-title")
      .attr("x", 10)
      .attr("y", 16)
      .text(titleText);
    if (metaText) {
      g.append("text")
        .attr("class", "hover-callout-meta")
        .attr("x", 10)
        .attr("y", 33)
        .text(metaText);
    }
  }

  function isLabelHidden(node) {
    if (!node) return true;
    if (node.id === hoverNodeId) return true; // Floating callout replaces inline label on hover.
    if (node.id === selectedNodeId || node.isRoot) return false;
    return hiddenLabelIds.has(node.id);
  }

  function isNodeFaded(nodeId) {
    if (!hoverNodeId) return false;
    if (nodeId === hoverNodeId) return false;
    return !isNeighbor(nodeId, hoverNodeId);
  }

  function isLinkHighlighted(link) {
    if (hoverNodeId) {
      return getNodeId(link.source) === hoverNodeId || getNodeId(link.target) === hoverNodeId;
    }
    if (selectedNodeId) {
      return getNodeId(link.source) === selectedNodeId || getNodeId(link.target) === selectedNodeId;
    }
    return false;
  }

  function isLinkFaded(link) {
    if (!hoverNodeId) return false;
    return !isLinkHighlighted(link);
  }

  function isNeighbor(candidateId, focusId) {
    for (const link of currentLinkSelection.data()) {
      const sourceId = getNodeId(link.source);
      const targetId = getNodeId(link.target);
      if ((sourceId === focusId && targetId === candidateId) || (targetId === focusId && sourceId === candidateId)) {
        return true;
      }
    }
    return false;
  }

  function applyLayoutForces(nodes) {
    const xForce = simulation.force("xpos");
    const yForce = simulation.force("ypos");
    const validYears = nodes.map((node) => node.year).filter(hasValidYear);
    currentYearLayout = buildYearLayout(validYears, width);
    currentYearRange = currentYearLayout
      ? { minYear: currentYearLayout.minYear, maxYear: currentYearLayout.maxYear }
      : null;

    if (layoutMode === LAYOUT_MODE_YEAR && currentYearLayout) {
      columnTargetY = computeColumnTargetY(nodes, height, yearBarsEnabled);
      simulation.force("link").strength(0.05);
      simulation.force("charge").strength(-35);
      xForce
        .x((node) => (hasValidYear(node?.year) ? yearToX(node?.year, currentYearLayout, width) : unknownYearX(node, currentYearLayout, width)))
        .strength(0.95);
      yForce
        .y((node) => columnTargetY.get(node.id) ?? height / 2)
        .strength(0.75);
      drawYearGuides(currentYearLayout, nodes);
      drawYearBars(nodes, currentYearLayout);
    } else {
      columnTargetY = new Map();
      simulation.force("link").strength(LINK_STRENGTH);
      simulation.force("charge").strength((d) => (d?.isRoot ? ROOT_CHARGE : DEFAULT_CHARGE));
      xForce.x(width / 2).strength(CENTERING_X_STRENGTH);
      yForce.y(height / 2).strength(CENTERING_Y_STRENGTH);
      clearYearGuides();
      clearYearBars();
    }
  }

  function recomputeLabelVisibility() {
    hiddenLabelIds = new Set();
    labelCharBudgets = new Map();
    const nodes = simulation.nodes() || [];
    if (!nodes.length) return;

    const maxKnownYear = currentYearLayout?.maxYear ?? null;
    const colGap = currentYearLayout?.gap ?? 160;
    const rightPad = currentYearLayout?.rightPad ?? 170;

    for (const node of nodes) {
      const r = radiusForNode(node);
      let availPx;
      if (layoutMode === LAYOUT_MODE_YEAR && currentYearLayout) {
        const isRightmost = hasValidYear(node.year) && node.year === maxKnownYear;
        availPx = isRightmost ? Math.max(115, rightPad - r - 18) : Math.max(76, colGap - r - 24);
      } else {
        availPx = 148;
      }
      const maxChars = Math.max(12, Math.min(30, Math.floor(availPx / 6.1)));
      labelCharBudgets.set(node.id, maxChars);
    }

    // Priority-ordered 2D bounding-box check so inline labels never collide.
    const ordered = [...nodes].sort((a, b) => labelPriority(b, selectedNodeId) - labelPriority(a, selectedNodeId));
    const placedBoxes = [];

    for (const node of ordered) {
      const x = layoutMode === LAYOUT_MODE_YEAR && currentYearLayout
        ? (hasValidYear(node.year) ? yearToX(node.year, currentYearLayout, width) : unknownYearX(node, currentYearLayout, width))
        : (node.x ?? width / 2);
      const y = layoutMode === LAYOUT_MODE_YEAR && columnTargetY.has(node.id)
        ? columnTargetY.get(node.id)
        : (node.y ?? height / 2);
      const r = radiusForNode(node);
      const maxChars = labelCharBudgets.get(node.id) ?? 20;
      const text = shortTitle(node.title, maxChars);
      const box = {
        x1: x + r + 4,
        x2: x + r + 8 + text.length * 6.0,
        y1: y - 9,
        y2: y + 9,
      };

      const mustShow = Boolean(node.isRoot || node.id === selectedNodeId);
      const overlaps = placedBoxes.some((b) => boxesOverlap(box, b));
      if (!mustShow && overlaps) {
        hiddenLabelIds.add(node.id);
      } else {
        placedBoxes.push(box);
      }
    }
  }

  function drawYearBars(nodes, layout) {
    if (!yearBarsEnabled) {
      clearYearBars();
      return;
    }

    const bars = buildYearHistogram(nodes, layout, width);
    if (!bars.length) {
      clearYearBars();
      return;
    }

    const maxCount = Math.max(...bars.map((bar) => bar.count), 1);
    const maxBarHeight = Math.max(22, Math.min(54, height * 0.095));
    const barBaseY = height - 10;
    const barWidth = Math.max(12, Math.min(38, (layout.gap || width * 0.08) * 0.42));

    const selection = barLayer
      .selectAll("rect.year-bar")
      .data(bars, (d) => d.key)
      .join(
        (enter) => enter.append("rect").attr("class", "year-bar"),
        (update) => update,
        (exit) => exit.remove(),
      )
      .attr("x", (d) => d.x - barWidth / 2)
      .attr("width", barWidth)
      .attr("rx", 3)
      .attr("ry", 3)
      .attr("y", (d) => barBaseY - Math.max(5, (d.count / maxCount) * maxBarHeight))
      .attr("height", (d) => Math.max(5, (d.count / maxCount) * maxBarHeight))
      .classed("is-unknown", (d) => d.isUnknown);

    selection
      .selectAll("title")
      .data((d) => [d])
      .join("title")
      .text((d) => `${d.label}: ${d.count} paper${d.count === 1 ? "" : "s"}`);
  }

  function drawYearGuides(layout, nodes = []) {
    const ticks = layout.tickYears;
    const topY = 26;
    const bottomY = yearBarsEnabled ? height - 14 : height - 18;
    const hasUnknownNodes = nodes.some((n) => !hasValidYear(n?.year));
    const unknownData = hasUnknownNodes ? [layout.unknownX] : [];

    guideLayer
      .selectAll("line.year-guide")
      .data(ticks, (d) => String(d))
      .join(
        (enter) => enter.append("line").attr("class", "year-guide"),
        (update) => update,
        (exit) => exit.remove(),
      )
      .attr("x1", (year) => yearToX(year, layout, width))
      .attr("x2", (year) => yearToX(year, layout, width))
      .attr("y1", topY)
      .attr("y2", bottomY);

    guideLayer
      .selectAll("text.year-guide-label")
      .data(ticks, (d) => String(d))
      .join(
        (enter) => enter.append("text").attr("class", "year-guide-label"),
        (update) => update,
        (exit) => exit.remove(),
      )
      .attr("x", (year) => yearToX(year, layout, width))
      .attr("y", 17)
      .text((year) => String(year));

    guideLayer
      .selectAll("line.year-guide-unknown")
      .data(unknownData)
      .join(
        (enter) => enter.append("line").attr("class", "year-guide year-guide-unknown"),
        (update) => update,
        (exit) => exit.remove(),
      )
      .attr("x1", (x) => x)
      .attr("x2", (x) => x)
      .attr("y1", topY)
      .attr("y2", bottomY);

    guideLayer
      .selectAll("text.year-guide-unknown-label")
      .data(unknownData)
      .join(
        (enter) => enter.append("text").attr("class", "year-guide-label year-guide-unknown-label"),
        (update) => update,
        (exit) => exit.remove(),
      )
      .attr("x", (x) => x)
      .attr("y", 17)
      .text("Unknown");
  }

  function clearYearGuides() {
    guideLayer.selectAll("line.year-guide").remove();
    guideLayer.selectAll("text.year-guide-label").remove();
  }

  function clearYearBars() {
    barLayer.selectAll("rect.year-bar").remove();
  }

  function resizeIfNeeded() {
    const nextWidth = Math.max(640, svgEl.clientWidth || 640);
    const nextHeight = Math.max(360, svgEl.clientHeight || 360);
    if (nextWidth === width && nextHeight === height) return;
    width = nextWidth;
    height = nextHeight;
    svg.attr("viewBox", `0 0 ${width} ${height}`);
    simulation.force("center", d3.forceCenter(width / 2, height / 2));
    applyLayoutForces(simulation.nodes() || []);
    recomputeLabelVisibility();
    simulation.alpha(0.4).restart();
  }

  function resetView() {
    svg.transition().duration(220).call(zoom.transform, d3.zoomIdentity);
  }

  function setLayoutMode(nextMode) {
    const normalized = normalizeLayoutMode(nextMode);
    if (normalized === layoutMode) return false;
    layoutMode = normalized;
    applyLayoutForces(simulation.nodes() || []);
    recomputeLabelVisibility();
    updateClasses();
    simulation.alpha(0.75).restart();
    return true;
  }

  function getLayoutMode() {
    return layoutMode;
  }

  function setYearBarsEnabled(nextEnabled) {
    const normalized = Boolean(nextEnabled);
    if (normalized === yearBarsEnabled) return false;
    yearBarsEnabled = normalized;
    applyLayoutForces(simulation.nodes() || []);
    recomputeLabelVisibility();
    updateClasses();
    return true;
  }

  function getYearBarsEnabled() {
    return yearBarsEnabled;
  }

  function getLayoutMetadata() {
    return {
      mode: layoutMode,
      yearRange: currentYearRange ? { ...currentYearRange } : null,
      yearBarsEnabled,
    };
  }

  function destroy() {
    simulation.stop();
  }

  function dragStarted(event) {
    if (!event.active) simulation.alphaTarget(0.25).restart();
    event.subject.fx = event.subject.x;
    event.subject.fy = event.subject.y;
  }

  function dragged(event) {
    event.subject.fx = event.x;
    event.subject.fy = event.y;
  }

  function dragEnded(event) {
    if (!event.active) simulation.alphaTarget(0);
    event.subject.fx = null;
    event.subject.fy = null;
  }

  return {
    render,
    resetView,
    destroy,
    setHoveredNode,
    setLayoutMode,
    getLayoutMode,
    setYearBarsEnabled,
    getYearBarsEnabled,
    getLayoutMetadata,
  };
}

function linkPath(d) {
  const x1 = d.source?.x ?? 0;
  const y1 = d.source?.y ?? 0;
  const x2 = d.target?.x ?? 0;
  const y2 = d.target?.y ?? 0;
  const dx = x2 - x1;
  if (Math.abs(dx) < 8) {
    // Same-year edges arc cleanly to the left so they don't cut through inline right labels.
    const bow = Math.min(46, Math.max(24, Math.abs(y2 - y1) * 0.25));
    return `M${x1},${y1} C${x1 - bow},${y1} ${x2 - bow},${y2} ${x2},${y2}`;
  }
  const cx = (x1 + x2) / 2;
  return `M${x1},${y1} C${cx},${y1} ${cx},${y2} ${x2},${y2}`;
}

function computeColumnTargetY(nodes, height, yearBarsEnabled) {
  const topY = 46;
  const bottomY = yearBarsEnabled ? Math.max(topY + 120, height - 84) : Math.max(topY + 120, height - 32);
  const midY = (topY + bottomY) / 2;
  const usableH = Math.max(120, bottomY - topY);

  const columns = new Map();
  for (const node of nodes) {
    const key = hasValidYear(node?.year) ? String(node.year) : "unknown";
    if (!columns.has(key)) columns.set(key, []);
    columns.get(key).push(node);
  }

  const targetY = new Map();
  for (const list of columns.values()) {
    const ordered = orderColumnCenterOut(list);
    const count = ordered.length;
    if (count === 1) {
      targetY.set(ordered[0].id, midY);
      continue;
    }

    const idealStep = Math.min(54, usableH / Math.max(1, count - 1));
    const totalSpan = idealStep * (count - 1);
    const startY = midY - totalSpan / 2;
    for (let i = 0; i < count; i += 1) {
      targetY.set(ordered[i].id, startY + i * idealStep);
    }
  }
  return targetY;
}

function orderColumnCenterOut(nodes) {
  const sorted = [...nodes].sort((a, b) => {
    if (a.isRoot !== b.isRoot) return a.isRoot ? -1 : 1;
    if ((a.state === "expanded") !== (b.state === "expanded")) return a.state === "expanded" ? -1 : 1;
    const citeDiff = (Number(b.citationCount) || 0) - (Number(a.citationCount) || 0);
    if (citeDiff !== 0) return citeDiff;
    return String(a.id || "").localeCompare(String(b.id || ""));
  });

  // Place highest-priority node (e.g. seed) in the middle, alternating above/below outward.
  const out = new Array(sorted.length);
  const mid = Math.floor((sorted.length - 1) / 2);
  out[mid] = sorted[0];
  let step = 1;
  for (let i = 1; i < sorted.length; i += 1) {
    const pos = i % 2 === 1 ? mid - step : mid + step;
    if (i % 2 === 0) step += 1;
    if (pos >= 0 && pos < sorted.length && out[pos] == null) {
      out[pos] = sorted[i];
    } else {
      const free = out.findIndex((item) => item == null);
      if (free >= 0) out[free] = sorted[i];
    }
  }
  return out.filter(Boolean);
}

function labelPriority(node, selectedNodeId) {
  let score = Math.log10((Number(node?.citationCount) || 0) + 1);
  if (node?.isRoot) score += 1000;
  if (node?.id === selectedNodeId) score += 500;
  if (node?.state === "expanded") score += 200;
  if (node?.isInReviewCart) score += 150;
  return score;
}

function boxesOverlap(a, b) {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

function radiusForNode(node) {
  const citations = Math.max(0, Number(node?.citationCount) || 0);
  const raw = 5.5 + Math.log10(citations + 1) * 2.15;
  const clamped = Math.max(5.5, Math.min(13.5, raw));
  return node?.isRoot ? Math.min(15, clamped + 2.5) : clamped;
}

function colorForNode(node) {
  if (node?.isRoot) return ROOT_COLOR;
  return STATE_COLORS[node?.state] || "#7b8794";
}

function shortTitle(title, max = 24) {
  if (!title) return "Untitled";
  return title.length > max ? `${title.slice(0, max - 1).trimEnd()}…` : title;
}

function getNodeId(nodeRef) {
  if (!nodeRef) return null;
  if (typeof nodeRef === "string") return nodeRef;
  return nodeRef.id ?? nodeRef.paperId ?? null;
}

function toPublicNode(node) {
  return { ...node };
}

function normalizeLayoutMode(mode) {
  return mode === LAYOUT_MODE_FORCE ? LAYOUT_MODE_FORCE : LAYOUT_MODE_YEAR;
}

function unknownYearX(node, layout, width) {
  return layout?.unknownX ?? width / 2;
}
