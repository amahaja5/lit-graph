export function createReviewCart({
  countEl,
  listEl,
  exportBibtexBtnEl,
  exportIdentifiersBtnEl,
  exportSortEl,
  onExportBibtex,
  onExportIdentifiers,
  onSelectNode,
} = {}) {
  exportBibtexBtnEl?.addEventListener("click", () => onExportBibtex?.({
    sortBy: exportSortEl?.value || "author",
  }));
  exportIdentifiersBtnEl?.addEventListener("click", () => onExportIdentifiers?.({
    sortBy: exportSortEl?.value || "author",
  }));

  listEl?.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-paper-id]");
    if (!button) return;
    onSelectNode?.(button.dataset.paperId);
  });

  function render(nodes, { exportLocked = false } = {}) {
    const items = Array.isArray(nodes) ? nodes : [];
    const exportDisabled = exportLocked || items.length === 0;
    const lockedTitle = exportLocked ? "Sign in with an approved Zotero account to export." : "";
    countEl.textContent = String(items.length);
    if (exportBibtexBtnEl) {
      exportBibtexBtnEl.disabled = exportDisabled;
      exportBibtexBtnEl.title = lockedTitle;
    }
    if (exportIdentifiersBtnEl) {
      exportIdentifiersBtnEl.disabled = exportDisabled;
      exportIdentifiersBtnEl.title = lockedTitle;
    }
    if (exportSortEl) {
      exportSortEl.disabled = exportDisabled;
      exportSortEl.title = lockedTitle;
    }

    listEl.replaceChildren();
    if (!items.length) {
      const empty = document.createElement("li");
      empty.className = "review-empty";
      empty.textContent = "No papers selected yet.";
      listEl.append(empty);
      return;
    }

    for (const node of items) {
      const li = document.createElement("li");
      li.className = "review-item";

      const button = document.createElement("button");
      button.type = "button";
      button.className = "secondary";
      button.dataset.paperId = node.paperId;
      button.textContent = node.title;
      button.classList.add("review-item-title");

      const meta = document.createElement("div");
      meta.className = "review-item-meta";
      meta.textContent = `${node.year ?? "Unknown year"} • ${node.venue || "Unknown venue"}`;

      li.append(button, meta);
      listEl.append(li);
    }
  }

  return { render };
}
