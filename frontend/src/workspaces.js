import { installAccountControl } from './shared/zoteroAccount.js';

const names = new Set(['discover', 'explore', 'audit', 'import']);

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
showWorkspace();
installAccountControl();
