import { createApiClient } from "../apiClient.js";
import { isDemoMode } from "../graph/demoCatalog.js";
import { formatAuthorNames } from "../graph/normalize.js";
import { formatErrorMessage } from "../shared/errors.js";
import { onZoteroChange, signInToZotero, zoteroStatus } from "../shared/zoteroAccount.js";
import {
  DEFAULT_DISCOVER_DEMO_KEY,
  DISCOVER_DEMOS,
  createDiscoverDemoClient,
} from "./discoverDemoCatalog.js";

const api = createApiClient();
const demoClient = createDiscoverDemoClient();

const LIVE_INPUT_PLACEHOLDER = "e.g. what are good modern theory papers on game theory and crowding";
const DEMO_INPUT_PLACEHOLDER = "Sign in with an approved Zotero account to run custom ontology queries";
const DEMO_GRAPH_LOCK_HINT = "Sign in with an approved Zotero account to open papers in the Graph.";
const DEMO_WANDER_LOCK_HINT = "Sign in with an approved Zotero account to wander your Zotero shelves.";

const els = {
  root: document.getElementById("discover-workspace"),
  demoBar: document.getElementById("discover-demo-bar"),
  demoSignIn: document.getElementById("discover-demo-signin"),
  demoRequestLink: document.getElementById("discover-request-link"),
  demoPresets: document.getElementById("discover-demo-presets"),
  body: document.getElementById("discover-body"),
  form: document.getElementById("discover-form"),
  input: document.getElementById("discover-input"),
  submit: document.getElementById("discover-submit"),
  examples: document.getElementById("discover-examples"),
  chipsWrap: document.getElementById("discover-chips-wrap"),
  chips: document.getElementById("discover-chips"),
  status: document.getElementById("discover-status"),
  results: document.getElementById("discover-results"),
  wanderTrigger: document.getElementById("wander-trigger-btn"),
  wanderDemoNote: document.getElementById("wander-demo-note"),
  wanderSubtitle: document.getElementById("wander-subtitle"),
  wanderStatus: document.getElementById("wander-status"),
  wanderShelves: document.getElementById("wander-shelves"),
};

if (els.root) {
  let locked = true;
  let authResolved = false;
  let searchBusy = false;
  let wanderBusy = false;
  let contactFetched = false;
  let activeDemoKey = DEFAULT_DISCOVER_DEMO_KEY;
  let activeDemoRequestId = 0;
  let activeQuery = "";
  let activePlan = null;
  let activeResults = [];
  let activeOverrides = {};
  let showingStaticDemo = false;

  function renderDemoPresets() {
    if (!els.demoPresets) return;
    els.demoPresets.replaceChildren();
    for (const demo of DISCOVER_DEMOS) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "demo-preset-btn";
      button.dataset.discoverDemoKey = demo.key;
      button.setAttribute("aria-pressed", String(locked && activeDemoKey === demo.key));

      const top = document.createElement("span");
      top.className = "demo-preset-top";
      const badge = document.createElement("span");
      badge.className = "demo-preset-badge";
      badge.textContent = demo.badge;
      top.append(badge);

      const title = document.createElement("span");
      title.className = "demo-preset-title";
      title.textContent = demo.title;

      const meta = document.createElement("span");
      meta.className = "demo-preset-meta";
      meta.textContent = demo.subtitle;

      button.append(top, title, meta);
      button.addEventListener("click", () => loadDiscoverDemo(demo.key));
      els.demoPresets.append(button);
    }
  }

  function updateDemoPresetSelection() {
    if (!els.demoPresets) return;
    for (const btn of els.demoPresets.querySelectorAll("button[data-discover-demo-key]")) {
      btn.setAttribute("aria-pressed", String(locked && btn.dataset.discoverDemoKey === activeDemoKey));
    }
  }

  async function hydrateDiscoverContactLink() {
    if (contactFetched || !els.demoRequestLink) return;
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
      els.demoRequestLink.href = `mailto:${contact.email}?subject=${encodeURIComponent("Groundwork access request")}&body=${encodeURIComponent(body)}`;
      els.demoRequestLink.hidden = false;
    } catch { /* Optional access-request link stays hidden when unconfigured. */ }
  }

  async function loadDiscoverDemo(keyOrQuery = DEFAULT_DISCOVER_DEMO_KEY) {
    if (!locked) return;
    const requestId = ++activeDemoRequestId;
    setDiscoverStatus("Loading preloaded discovery demo…");
    try {
      const { entry, snapshot } = await demoClient.loadDemo(keyOrQuery);
      if (requestId !== activeDemoRequestId || !locked) return;
      activeDemoKey = entry.key;
      activeQuery = entry.query;
      activePlan = snapshot.plan;
      activeResults = snapshot.results || [];
      activeOverrides = {};
      showingStaticDemo = true;
      updateDemoPresetSelection();
      if (els.input) els.input.value = entry.query;
      renderOntologyChips(activePlan);
      renderDiscoverResults(activeResults);
      const count = activeResults.length;
      setDiscoverStatus(
        `Static demo — showing ${count} preloaded paper${count === 1 ? "" : "s"}. Sign in with an approved Zotero account for live ontology discovery, chip refinement, and opening papers in the Graph.`,
      );
    } catch (error) {
      if (requestId !== activeDemoRequestId) return;
      setDiscoverStatus(formatErrorMessage(error), true);
    }
  }

  function applyAuth(status) {
    const wasLocked = locked;
    authResolved = true;
    locked = isDemoMode(status, { search: window.location.search });

    if (els.demoBar) els.demoBar.hidden = !locked;
    if (els.demoSignIn) {
      const canSignIn = Boolean(status?.configured);
      els.demoSignIn.hidden = Boolean(status?.connected);
      els.demoSignIn.disabled = !canSignIn;
      els.demoSignIn.title = !canSignIn ? "Zotero sign-in is not set up on this server." : "";
    }
    if (els.examples) els.examples.hidden = locked;
    if (els.input) {
      els.input.disabled = locked;
      els.input.placeholder = locked ? DEMO_INPUT_PLACEHOLDER : LIVE_INPUT_PLACEHOLDER;
      els.input.title = locked ? DEMO_INPUT_PLACEHOLDER : "";
    }
    if (els.submit) {
      els.submit.disabled = locked || searchBusy;
      if (!searchBusy) {
        els.submit.textContent = locked ? "Sign in to search" : "Discover";
      }
      els.submit.title = locked ? DEMO_INPUT_PLACEHOLDER : "";
    }
    if (els.wanderTrigger) {
      els.wanderTrigger.disabled = locked || wanderBusy;
      els.wanderTrigger.title = locked ? DEMO_WANDER_LOCK_HINT : "";
    }
    if (els.wanderDemoNote) els.wanderDemoNote.hidden = !locked;

    updateDemoPresetSelection();

    if (locked) {
      hydrateDiscoverContactLink();
      if (location.hash === "#discover" && (!showingStaticDemo || !activeResults.length)) {
        loadDiscoverDemo(activeDemoKey);
      } else if (activePlan || activeResults.length) {
        renderOntologyChips(activePlan);
        renderDiscoverResults(activeResults);
      }
    } else if (wasLocked && (activePlan || activeResults.length)) {
      showingStaticDemo = false;
      renderOntologyChips(activePlan);
      renderDiscoverResults(activeResults);
      const count = activeResults.length;
      if (count) {
        setDiscoverStatus(
          `Signed in — tweak any ontology chip above to refine, run a custom query, or open a paper in the Graph.`,
        );
      }
    }
  }

  function openInGraph(paperId) {
    if (locked || !paperId) return;
    window.dispatchEvent(new CustomEvent("litgraph-open-seed", { detail: { paperId } }));
    if (location.hash !== "#explore") location.hash = "explore";
  }

  async function runDiscover(queryText, overrides = {}) {
    if (locked || searchBusy) return;
    const q = String(queryText || "").trim();
    if (!q) return;

    activeQuery = q;
    activeOverrides = overrides;
    showingStaticDemo = false;
    if (els.input && els.input.value !== q) els.input.value = q;

    searchBusy = true;
    if (els.submit) {
      els.submit.disabled = true;
      els.submit.textContent = "Searching…";
    }
    setDiscoverStatus(`Mapping "${q}" across arXiv, JEL, PubMed & Semantic Scholar…`);

    try {
      const data = await api.discoverByDescriptor(q, overrides);
      activePlan = data?.plan || null;
      activeResults = Array.isArray(data?.results) ? data.results : [];
      renderOntologyChips(activePlan);
      renderDiscoverResults(activeResults);
      const count = activeResults.length;
      setDiscoverStatus(
        count
          ? `Found ${count} grounded paper${count === 1 ? "" : "s"}. Tweak any ontology chip above to refine, or open a paper in the Graph.`
          : "No papers matched those ontology filters. Try removing a chip or broadening your description.",
      );
    } catch (error) {
      setDiscoverStatus(formatErrorMessage(error), true);
    } finally {
      searchBusy = false;
      if (els.submit) {
        els.submit.disabled = locked;
        els.submit.textContent = locked ? "Sign in to search" : "Discover";
      }
    }
  }

  function setDiscoverStatus(message, isError = false) {
    if (!els.status) return;
    els.status.textContent = message;
    els.status.hidden = !message;
    els.status.classList.toggle("audit-error", Boolean(isError));
  }

  function renderOntologyChips(plan) {
    if (!els.chipsWrap || !els.chips) return;
    els.chips.replaceChildren();
    if (!plan) {
      els.chipsWrap.hidden = true;
      return;
    }

    const addChip = (label, onRemove, tone = "") => {
      const span = document.createElement("span");
      span.className = `ontology-chip${tone ? ` tone-${tone}` : ""}`;
      const text = document.createElement("span");
      text.textContent = label;
      span.append(text);
      if (onRemove && !locked) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ontology-chip-remove";
        btn.setAttribute("aria-label", `Remove ${label}`);
        btn.textContent = "×";
        btn.addEventListener("click", onRemove);
        span.append(btn);
      }
      els.chips.append(span);
    };

    for (const field of plan.s2Fields || []) {
      addChip(`Field: ${field}`, () => {
        const next = (plan.s2Fields || []).filter((f) => f !== field);
        runDiscover(activeQuery, { ...activeOverrides, s2Fields: next });
      }, "field");
    }

    for (const cat of plan.arxivCategories || []) {
      const code = typeof cat === "string" ? cat : cat.code;
      addChip(`arXiv: ${code}`, () => {
        const next = (plan.arxivCategories || []).map((c) => (typeof c === "string" ? c : c.code)).filter((c) => c !== code);
        runDiscover(activeQuery, { ...activeOverrides, arxivCategories: next });
      }, "arxiv");
    }

    for (const jel of plan.jelCodes || []) {
      addChip(`JEL ${jel.code}: ${jel.label}`, null, "jel");
    }

    for (const nber of plan.nberPrograms || []) {
      addChip(`NBER: ${nber.name}`, null, "jel");
    }

    for (const mesh of plan.meshBranches || []) {
      addChip(`MeSH ${mesh.code}: ${mesh.label}`, null, "pubmed");
    }

    if (plan.usePubmed) {
      addChip("PubMed · MeSH", () => {
        runDiscover(activeQuery, { ...activeOverrides, usePubmed: false });
      }, "pubmed");
    }

    if (plan.yearLabel) {
      addChip(`Years: ${plan.yearLabel}`, () => {
        runDiscover(activeQuery, { ...activeOverrides, yearRange: null });
      }, "year");
    }

    if (plan.style && plan.style !== "any") {
      addChip(`Style: ${plan.style}`, () => {
        runDiscover(activeQuery, { ...activeOverrides, style: "any" });
      }, "style");
    }

    for (const q of plan.canonicalQueries || []) {
      addChip(`“${q}”`, (plan.canonicalQueries || []).length > 1 ? () => {
        const next = (plan.canonicalQueries || []).filter((item) => item !== q);
        runDiscover(activeQuery, { ...activeOverrides, canonicalQueries: next });
      } : null, "query");
    }

    els.chipsWrap.hidden = els.chips.childElementCount === 0;
  }

  function renderDiscoverResults(items) {
    if (!els.results) return;
    els.results.replaceChildren();
    if (!items.length) return;

    for (const paper of items) {
      const li = document.createElement("li");
      li.className = "discover-card";

      const main = document.createElement("div");
      main.className = "discover-card-body";

      if (paper.reasons?.length) {
        const badges = document.createElement("div");
        badges.className = "discover-card-badges";
        for (const r of paper.reasons) {
          const span = document.createElement("span");
          span.className = "vibe-reason-chip";
          span.textContent = r;
          badges.append(span);
        }
        main.append(badges);
      }

      const title = document.createElement("div");
      title.className = "discover-card-title";
      title.textContent = paper.title;

      const meta = document.createElement("div");
      meta.className = "discover-card-meta";
      meta.textContent = [
        formatAuthorNames(paper.authors, { max: 4 }),
        paper.year ?? null,
        paper.venue || null,
        paper.citationCount ? `${paper.citationCount.toLocaleString()} citations` : null,
      ].filter(Boolean).join(" · ");

      main.append(title, meta);
      if (paper.tldr) {
        const tldr = document.createElement("p");
        tldr.className = "discover-card-tldr";
        tldr.textContent = paper.tldr;
        main.append(tldr);
      }

      const actions = document.createElement("div");
      actions.className = "discover-card-actions";
      const graphBtn = document.createElement("button");
      graphBtn.type = "button";
      graphBtn.textContent = "Open in Graph →";
      graphBtn.disabled = locked;
      if (locked) {
        graphBtn.title = DEMO_GRAPH_LOCK_HINT;
      } else {
        graphBtn.addEventListener("click", () => openInGraph(paper.paperId));
      }
      actions.append(graphBtn);

      const safeUrl = typeof paper.url === "string" && /^https?:\/\//i.test(paper.url.trim()) ? paper.url.trim() : "";
      if (safeUrl) {
        const link = document.createElement("a");
        link.href = safeUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.className = "discover-source-link";
        link.textContent = "Source";
        actions.append(link);
      }

      li.append(main, actions);
      els.results.append(li);
    }
  }

  async function runWander() {
    if (locked || wanderBusy) return;
    wanderBusy = true;
    if (els.wanderTrigger) {
      els.wanderTrigger.disabled = true;
      els.wanderTrigger.textContent = "Shuffling shelves…";
    }
    if (els.wanderStatus) {
      els.wanderStatus.hidden = false;
      els.wanderStatus.classList.remove("audit-error");
      els.wanderStatus.textContent = "Sampling your Zotero library and building Author B-Sides, Cross-Aisle, and Dusty Corner shelves…";
    }

    try {
      const data = await api.wanderZoteroShelves();
      renderWanderShelves(data);
    } catch (error) {
      if (els.wanderShelves) els.wanderShelves.replaceChildren();
      if (els.wanderStatus) {
        els.wanderStatus.hidden = false;
        els.wanderStatus.classList.add("audit-error");
        els.wanderStatus.textContent = formatErrorMessage(error);
      }
    } finally {
      wanderBusy = false;
      if (els.wanderTrigger) {
        els.wanderTrigger.disabled = locked;
        els.wanderTrigger.textContent = els.wanderShelves?.childElementCount ? "Shuffle shelves" : "Wander your Zotero shelves";
      }
    }
  }

  function renderWanderShelves(data) {
    if (!els.wanderShelves || !els.wanderStatus) return;
    els.wanderShelves.replaceChildren();

    const shelves = Array.isArray(data?.shelves) ? data.shelves : [];
    if (els.wanderSubtitle) {
      els.wanderSubtitle.textContent = data?.resolvedCount
        ? `Sampled ${data.sampledLibraryCount} Zotero items (${data.resolvedCount} matched in Semantic Scholar) — click any spine to map its neighborhood.`
        : "Serendipitous picks seeded strictly from your personal Zotero library.";
    }

    if (!shelves.length) {
      els.wanderStatus.hidden = false;
      els.wanderStatus.classList.remove("audit-error");
      els.wanderStatus.textContent = "No matched scholarly items with DOIs, arXiv IDs, or titles were found in your Zotero sample yet.";
      return;
    }

    els.wanderStatus.hidden = true;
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
        btn.textContent = "Open in Graph →";
        btn.addEventListener("click", () => openInGraph(item.paperId));
        actions.append(btn);
        li.append(actions);
        ul.append(li);
      }

      col.append(head, ul);
      els.wanderShelves.append(col);
    }
  }

  renderDemoPresets();

  els.form?.addEventListener("submit", (event) => {
    event.preventDefault();
    runDiscover(els.input?.value, {});
  });

  els.examples?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-example-query]");
    if (!btn) return;
    runDiscover(btn.dataset.exampleQuery, {});
  });

  els.wanderTrigger?.addEventListener("click", runWander);
  els.demoSignIn?.addEventListener("click", () => {
    signInToZotero().catch((err) => setDiscoverStatus(formatErrorMessage(err), true));
  });

  window.addEventListener("litgraph-workspace", (event) => {
    if (event.detail === "discover" && authResolved && locked && (!showingStaticDemo || !activeResults.length)) {
      loadDiscoverDemo(activeDemoKey);
    }
  });

  window.addEventListener("litgraph-open-discover", (event) => {
    const query = event.detail?.query;
    if (location.hash !== "#discover") location.hash = "discover";
    if (locked) {
      loadDiscoverDemo(query || activeDemoKey);
    } else if (query) {
      runDiscover(query, {});
    }
  });

  onZoteroChange(applyAuth);
  if (zoteroStatus() !== null) applyAuth(zoteroStatus());
}
