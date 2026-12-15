import { installAccountControl, onZoteroChange, zoteroStatus } from './shared/zoteroAccount.js';
import { isDemoMode } from './graph/demoCatalog.js';

const names = new Set(['discover', 'explore', 'audit', 'import']);
const discoverBtn = document.getElementById('nav-discover');

function syncDiscoverNav(status) {
  if (!discoverBtn) return;
  const locked = isDemoMode(status, { search: location.search });
  discoverBtn.hidden = locked;
  if (locked && location.hash === '#discover') {
    location.hash = 'explore';
  }
}

function showWorkspace() {
  const requested = location.hash.slice(1);
  const name = names.has(requested) ? requested : 'explore';
  document.body.classList.toggle('audit-active', name !== 'explore');
  const discoverEl = document.getElementById('discover-workspace');
  if (discoverEl) discoverEl.hidden = name !== 'discover';
  document.getElementById('manuscript-audit').hidden = name !== 'audit';
  document.getElementById('citation-import').hidden = name !== 'import';
  document.getElementById('search-form').hidden = name !== 'explore';
  for (const b of document.querySelectorAll('[data-workspace]')) b.setAttribute('aria-pressed', String(b.dataset.workspace === name));
  window.dispatchEvent(new Event('resize'));
  window.dispatchEvent(new CustomEvent('litgraph-workspace', { detail: name }));
}
for (const b of document.querySelectorAll('[data-workspace]')) b.addEventListener('click', () => {
  if (location.hash === `#${b.dataset.workspace}`) showWorkspace();
  else location.hash = b.dataset.workspace;
});
window.addEventListener('hashchange', showWorkspace);
onZoteroChange(syncDiscoverNav);
showWorkspace();
installAccountControl();
if (zoteroStatus() !== null) syncDiscoverNav(zoteroStatus());
