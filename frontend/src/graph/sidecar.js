import { formatAuthorNames } from "./normalize.js";

export function createSidecar({
  emptyEl,
  contentEl,
  titleEl,
  reasonsEl,
  metaEl,
  authorsEl,
  tldrEl,
  abstractEl,
  expandBtnEl,
  reviewBtnEl,
  dismissBtnEl,
  snippetsBtnEl,
  snippetsWrapEl,
  commentaryEl,
  sourceLinkEl,
  stateEl,
  onExpand,
  onToggleReview,
  onDismiss,
  onFindSnippets,
} = {}) {
  let currentNodeId = null;

  expandBtnEl?.addEventListener("click", () => {
    if (currentNodeId) onExpand?.(currentNodeId);
  });

  reviewBtnEl?.addEventListener("click", () => {
    if (currentNodeId) onToggleReview?.(currentNodeId);
  });

  dismissBtnEl?.addEventListener("click", () => {
    if (currentNodeId) onDismiss?.(currentNodeId);
  });

  snippetsBtnEl?.addEventListener("click", () => {
    if (currentNodeId) onFindSnippets?.(currentNodeId);
  });

  function clear() {
    currentNodeId = null;
    if (emptyEl) emptyEl.hidden = false;
    if (contentEl) contentEl.hidden = true;
  }

  function render(node, {
    canExpand = false,
    expandLocked = false,
    demoExpandable = false,
    demoMode = false,
    vibeMeta = null,
    snippetsState = null,
    onLoadSeed = null,
  } = {}) {
    if (!node) {
      clear();
      return;
    }

    currentNodeId = node.paperId;
    if (emptyEl) emptyEl.hidden = true;
    if (contentEl) contentEl.hidden = false;

    titleEl.textContent = node.title || "Untitled paper";

    if (reasonsEl) {
      const reasons = Array.isArray(vibeMeta?.reasons) ? vibeMeta.reasons : [];
      reasonsEl.replaceChildren();
      reasonsEl.hidden = reasons.length === 0;
      for (const reason of reasons) {
        const chip = document.createElement("span");
        chip.className = "vibe-reason-chip";
        chip.textContent = reason;
        reasonsEl.append(chip);
      }
    }

    metaEl.replaceChildren(...buildMetaChips(node));
    authorsEl.textContent = formatAuthorNames(node.authors, { max: 10 });

    if (tldrEl) {
      tldrEl.hidden = !node.tldr;
      tldrEl.textContent = node.tldr ? `TL;DR: ${node.tldr}` : "";
    }

    abstractEl.textContent = node.abstract || "Abstract unavailable.";

    const safeUrl = typeof node.url === "string" && /^https?:\/\//i.test(node.url.trim()) ? node.url.trim() : "";
    const hasUrl = Boolean(safeUrl);
    sourceLinkEl.hidden = !hasUrl;
    if (hasUrl) {
      sourceLinkEl.href = safeUrl;
    } else {
      sourceLinkEl.removeAttribute("href");
    }

    const stateLabel = formatState(node, { expandLocked, demoExpandable });
    stateEl.textContent = stateLabel;

    expandBtnEl.disabled = expandLocked || !canExpand;
    expandBtnEl.textContent = node.state === "loading"
      ? "Expanding..."
      : node.state === "expanded"
        ? "Expanded"
        : expandLocked
          ? "Sign in to expand"
          : demoExpandable
            ? "Expand Node (Demo)"
            : "Expand Node";

    reviewBtnEl.disabled = false;
    reviewBtnEl.textContent = node.isInReviewCart ? "Remove from Review" : "Add to Review";

    if (dismissBtnEl) {
      dismissBtnEl.hidden = demoMode || Boolean(node.isRoot);
    }

    if (snippetsBtnEl) {
      snippetsBtnEl.hidden = demoMode;
      snippetsBtnEl.disabled = Boolean(snippetsState?.loading);
      snippetsBtnEl.textContent = snippetsState?.loading ? "Searching passages..." : "Find critiques & passages";
    }

    if (snippetsWrapEl) {
      renderSnippets(snippetsWrapEl, snippetsState, onLoadSeed);
    }

    if (commentaryEl) {
      renderCommentaryLinks(commentaryEl, node);
    }
  }

  return { clear, render };
}

function buildMetaChips(node) {
  const chips = [
    ["Year", node.year ?? "Unknown"],
    ["Venue", node.venue || "Unknown"],
    ["Citations", numberOrDash(node.citationCount)],
    ["Influential", numberOrDash(node.influentialCitationCount)],
    ["References", numberOrDash(node.referenceCount)],
    ["Node State", node.state],
  ];

  return chips.map(([label, value]) => {
    const div = document.createElement("div");
    div.className = "meta-chip";

    const strong = document.createElement("strong");
    strong.textContent = label;

    const span = document.createElement("span");
    span.textContent = String(value);

    div.append(strong, span);
    return div;
  });
}

function formatState(node, { expandLocked = false, demoExpandable = false } = {}) {
  if (node.state === "error") {
    return node.errorMessage ? `Expansion failed: ${node.errorMessage}` : "Expansion failed.";
  }
  if (node.state === "expanded") {
    return "Node expanded (MVP does not refetch expanded nodes).";
  }
  if (node.state === "loading") {
    return "Loading citations and references...";
  }
  if (node.state === "unexplored") {
    if (expandLocked) {
      return "Demo mode: sign in with an approved Zotero account to expand live.";
    }
    if (demoExpandable) {
      return "Preloaded demo expansion available. Click Expand Node (Demo) to explore a second hop.";
    }
    return "Unexplored node. Click Expand Node to fetch first-page citations and references.";
  }
  return "";
}

function numberOrDash(value) {
  return Number.isFinite(value) ? String(value) : "-";
}

function renderSnippets(container, state, onLoadSeed) {
  container.replaceChildren();
  if (!state || (!state.loading && !state.error && !state.items?.length)) {
    container.hidden = true;
    return;
  }
  container.hidden = false;

  if (state.loading) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "Searching full-text passages for critiques, replications, and method comparisons…";
    container.append(p);
    return;
  }
  if (state.error) {
    const p = document.createElement("p");
    p.className = "audit-error";
    p.textContent = state.error;
    container.append(p);
    return;
  }

  const heading = document.createElement("h4");
  heading.className = "sidecar-subhead";
  heading.textContent = `Full-text passages (${state.items.length})`;
  container.append(heading);

  const list = document.createElement("ul");
  list.className = "snippet-list";
  for (const item of state.items) {
    const li = document.createElement("li");
    li.className = "snippet-item";

    const quote = document.createElement("p");
    quote.className = "snippet-text";
    quote.textContent = `"${item.text}"`;

    const meta = document.createElement("div");
    meta.className = "snippet-meta";
    const titleSpan = document.createElement("span");
    titleSpan.textContent = item.title || "Untitled paper";
    meta.append(titleSpan);

    if (item.paperId && onLoadSeed) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "secondary snippet-load-btn";
      btn.textContent = "Load seed";
      btn.addEventListener("click", () => onLoadSeed(item.paperId));
      meta.append(btn);
    }

    li.append(quote, meta);
    list.append(li);
  }
  container.append(list);
}

function renderCommentaryLinks(container, node) {
  container.replaceChildren();
  const title = String(node?.title || "").trim();
  const doi = node?.externalIds?.DOI || node?.externalIds?.doi || "";
  if (!title && !doi) {
    container.hidden = true;
    return;
  }
  container.hidden = false;

  const label = document.createElement("span");
  label.className = "commentary-label";
  label.textContent = "Off-index commentary:";
  container.append(label);

  const links = [];
  if (doi) {
    links.push({ label: "PubPeer", href: `https://pubpeer.com/search?q=${encodeURIComponent(doi)}` });
  } else if (title) {
    links.push({ label: "PubPeer", href: `https://pubpeer.com/search?q=${encodeURIComponent(title)}` });
  }
  if (title) {
    links.push({ label: "OpenReview", href: `https://openreview.net/search?term=${encodeURIComponent(title)}` });
    links.push({
      label: "Blogs & critiques",
      href: `https://www.google.com/search?q=${encodeURIComponent(`"${title}" (blog OR critique OR rebuttal OR replication)`)}`,
    });
  }

  for (const item of links) {
    const a = document.createElement("a");
    a.href = item.href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = item.label;
    container.append(a);
  }
}
