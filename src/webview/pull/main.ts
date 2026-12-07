import './style.css';
import type { FromPullWebview, PullViewState, ToPullWebview } from '../../protocol.ts';

declare function acquireVsCodeApi(): { postMessage(m: FromPullWebview): void };
const vscode = acquireVsCodeApi();
const post = (m: FromPullWebview) => vscode.postMessage(m);

/** The options of IntelliJ's "Add Pull Options" list, in its order. */
const OPTIONS: { flag: string; text: string }[] = [
  { flag: 'rebase', text: 'Rebase the current branch on top of incoming changes' },
  { flag: 'ff-only', text: 'Merge only if it can be fast-forwarded' },
  { flag: 'no-ff', text: 'Create a merge commit even if it can be fast-forwarded' },
  { flag: 'squash', text: 'Create a single commit for all pulled changes' },
  { flag: 'no-commit', text: 'Merge, but do not commit the result' },
  { flag: 'no-verify', text: 'Bypass the pre-merge and commit message hooks' },
];
/** Options that cannot be combined: choosing one removes the others. */
const CONFLICTS: Record<string, string[]> = {
  'rebase': ['ff-only', 'no-ff', 'squash', 'no-commit'],
  'ff-only': ['rebase', 'no-ff', 'squash'],
  'no-ff': ['rebase', 'ff-only', 'squash'],
  'squash': ['rebase', 'ff-only', 'no-ff'],
  'no-commit': ['rebase'],
  'no-verify': [],
};

let state: PullViewState | undefined;
let remote = '';
let options: string[] = [];
let menuOpen = false;

const app = document.getElementById('app')!;
app.innerHTML = `
  <div class="dialog">
    <div class="title" id="title">Pull</div>
    <div class="command">
      <span class="cmd">git pull</span>
      <select id="remote" title="Remote"></select>
      <input id="branch" list="branches" spellcheck="false" title="Branch to pull" placeholder="Branch">
      <datalist id="branches"></datalist>
    </div>
    <div class="chips" id="chips"></div>
    <div class="error" id="error"></div>
    <div class="actions">
      <span class="link" id="modify" tabindex="0">Modify options <span class="caret">▾</span></span>
      <span class="spacer"></span>
      <button class="primary" id="pull" title="Pull (Enter)">Pull</button>
      <button class="secondary" id="cancel" title="Cancel (Esc)">Cancel</button>
    </div>
    <div class="menu" id="menu"></div>
  </div>`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const remoteEl = $<HTMLSelectElement>('remote');
const branchEl = $<HTMLInputElement>('branch');
const listEl = $('branches');
const chipsEl = $('chips');
const menuEl = $('menu');
const pullBtn = $<HTMLButtonElement>('pull');

function esc(s: string): string {
  return s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
}

function renderBranches(): void {
  listEl.innerHTML = (state?.branches[remote] ?? []).map(b => `<option value="${esc(b)}"></option>`).join('');
}

function render(): void {
  if (!state) return;
  $('title').textContent = `Pull to ${state.branch}`;
  $('error').textContent = state.error;
  $('error').style.display = state.error ? 'block' : 'none';
  chipsEl.innerHTML = options.map(o => `<span class="chip" data-flag="${o}">--${o}<span class="x" title="Remove">×</span></span>`).join('');
  chipsEl.style.display = options.length > 0 ? 'flex' : 'none';
  menuEl.innerHTML = '<div class="menu-title">Add Pull Options</div>' + OPTIONS.map(o =>
    `<div class="menu-item${options.includes(o.flag) ? ' on' : ''}" data-flag="${o.flag}"><span class="check">${options.includes(o.flag) ? '✓' : ''}</span>` +
    `<span class="text">${esc(o.text)}</span><span class="flag">--${o.flag}</span></div>`).join('');
  menuEl.classList.toggle('open', menuOpen);
  pullBtn.disabled = state.busy || !remote || !branchEl.value.trim();
  pullBtn.textContent = state.busy ? 'Pulling…' : 'Pull';
}

function toggle(flag: string): void {
  if (options.includes(flag)) options = options.filter(o => o !== flag);
  else options = [...options.filter(o => !CONFLICTS[flag]?.includes(o)), flag];
  render();
}

function doPull(): void {
  const branch = branchEl.value.trim();
  if (!state || state.busy || !remote || !branch) return;
  post({ type: 'pull', remote, branch, options });
}

remoteEl.addEventListener('change', () => {
  remote = remoteEl.value;
  const known = state?.branches[remote] ?? [];
  const tracked = state?.tracked?.remote === remote ? state.tracked.branch : undefined;
  branchEl.value = tracked ?? (known.includes(state?.branch ?? '') ? state!.branch : known[0] ?? '');
  renderBranches();
  render();
});
branchEl.addEventListener('input', render);
// A click on the field shows the whole list, not only the branches that match the current text.
branchEl.addEventListener('focus', () => branchEl.select());
$('modify').addEventListener('click', e => { e.stopPropagation(); menuOpen = !menuOpen; render(); });
menuEl.addEventListener('click', e => {
  e.stopPropagation();
  const flag = (e.target as HTMLElement).closest<HTMLElement>('.menu-item')?.dataset.flag;
  if (flag) { menuOpen = false; toggle(flag); }
});
chipsEl.addEventListener('click', e => {
  const target = e.target as HTMLElement;
  const flag = target.closest<HTMLElement>('.chip')?.dataset.flag;
  if (flag && target.classList.contains('x')) toggle(flag);
});
pullBtn.addEventListener('click', doPull);
$('cancel').addEventListener('click', () => post({ type: 'cancel' }));
document.addEventListener('click', () => { if (menuOpen) { menuOpen = false; render(); } });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    e.preventDefault();
    if (menuOpen) { menuOpen = false; render(); }
    else post({ type: 'cancel' });
  } else if (e.key === 'Enter' && !menuOpen && document.activeElement !== $('modify')) {
    e.preventDefault();
    doPull();
  } else if ((e.key === 'Enter' || e.key === ' ') && document.activeElement === $('modify')) {
    e.preventDefault();
    menuOpen = !menuOpen;
    render();
  }
});

window.addEventListener('message', (e: MessageEvent<ToPullWebview>) => {
  if (e.data.type !== 'state') return;
  const first = !state;
  state = e.data.state;
  if (first) {
    remote = state.remote;
    options = [...state.options];
    remoteEl.innerHTML = state.remotes.map(r => `<option${r === remote ? ' selected' : ''}>${esc(r)}</option>`).join('');
    branchEl.value = state.target;
    renderBranches();
  }
  render();
  if (first) pullBtn.focus();
});

post({ type: 'ready' });
