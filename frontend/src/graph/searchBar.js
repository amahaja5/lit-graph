export function createSearchBar({ formEl, inputEl, submitBtnEl, statusEl, errorEl, onSubmit }) {
  if (!formEl || !inputEl || !submitBtnEl) {
    throw new Error("Search bar elements are required");
  }

  const defaultPlaceholder = inputEl.placeholder;
  const defaultButtonLabel = submitBtnEl.textContent || "Load Seed";
  let isLoading = false;
  let isLocked = false;
  let lockedPlaceholder = defaultPlaceholder;
  let lockedButtonLabel = defaultButtonLabel;

  function syncControls() {
    submitBtnEl.disabled = isLoading || isLocked;
    inputEl.disabled = isLoading || isLocked;
    inputEl.placeholder = isLocked ? lockedPlaceholder : defaultPlaceholder;
    submitBtnEl.textContent = isLoading
      ? "Loading..."
      : isLocked
        ? lockedButtonLabel
        : defaultButtonLabel;
  }

  formEl.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (isLocked) return;
    const value = inputEl.value.trim();
    if (!value) {
      setError("Enter a topic, title, or paper identifier (DOI, ARXIV, PMID, NBER, or Semantic Scholar paperId).");
      return;
    }
    clearError();
    await onSubmit?.(value);
  });

  function setLoading(loading) {
    isLoading = Boolean(loading);
    syncControls();
  }

  function setLocked(locked, { placeholder = defaultPlaceholder, buttonLabel = defaultButtonLabel } = {}) {
    isLocked = Boolean(locked);
    lockedPlaceholder = placeholder;
    lockedButtonLabel = buttonLabel;
    syncControls();
  }

  function setStatus(message = "") {
    if (statusEl) statusEl.textContent = message;
  }

  function setError(message = "") {
    if (errorEl) errorEl.textContent = message;
  }

  function clearError() {
    setError("");
  }

  return {
    setLoading,
    setLocked,
    setStatus,
    setError,
    clearError,
    focus() {
      if (!isLocked) inputEl.focus();
    },
    setValue(value) {
      inputEl.value = value ?? "";
    },
    getValue() {
      return inputEl.value;
    },
  };
}
