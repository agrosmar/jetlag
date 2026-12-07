import './style.css';
import type { ChangeItem, CommitViewState, FromCommitWebview, ToCommitWebview } from '../../protocol.ts';
import refreshLight from '../../../resources/icons/refresh.svg';
import refreshDark from '../../../resources/icons/refresh_dark.svg';
import revertLight from '../../../resources/icons/revert.svg';
import revertDark from '../../../resources/icons/revert_dark.svg';
import diffLight from '../../../resources/icons/diff.svg';
import diffDark from '../../../resources/icons/diff_dark.svg';
import expandLight from '../../../resources/icons/expandAll.svg';
import expandDark from '../../../resources/icons/expandAll_dark.svg';
import collapseLight from '../../../resources/icons/collapseAll.svg';
import collapseDark from '../../../resources/icons/collapseAll_dark.svg';
import fileLight from '../../../resources/icons/text.svg';
import fileDark from '../../../resources/icons/text_dark.svg';
import chevronLight from '../../../resources/icons/chevronRight.svg';
import chevronDark from '../../../resources/icons/chevronRight_dark.svg';

declare function acquireVsCodeApi(): { postMessage(m: FromCommitWebview): void; getState(): any; setState(s: any): void };
const vscode = acquireVsCodeApi();
const post = (m: FromCommitWebview) => vscode.postMessage(m);

const isDark = () => document.body.classList.contains('vscode-dark') || document.body.classList.contains('vscode-high-contrast');
const icon = (light: string, dark: string) => (isDark() ? dark : light);

interface Row {
  id: string;
  depth: number;
  kind: 'group' | 'repo' | 'file';
  /** Repository root of a repo row. */
  root?: string;
  label: string;
  detail: string;
  /** Files under this node (a file row has exactly itself). */
  files: ChangeItem[];
  collapsed?: boolean;
  item?: ChangeItem;
}

let state: CommitViewState = { repos: [], included: [], message: '', amend: false, busy: false, error: '' };
let included = new Set<string>();
const collapsed = new Set<string>(vscode.getState()?.collapsed ?? ['group:unversioned']);
let selected = new Set<string>();
let anchor: string | undefined;
let rows: Row[] = [];

const app = document.getElementById('app')!;
app.innerHTML = `
  <div class="toolbar">
    <button class="tb" id="tb-refresh" title="Refresh"></button>
    <button class="tb" id="tb-rollback" title="Rollback… (Ctrl+Alt+Z)"></button>
    <button class="tb" id="tb-diff" title="Show Diff (Ctrl+D)"></button>
    <span class="tb-sep"></span>
    <button class="tb" id="tb-expand" title="Expand All"></button>
    <button class="tb" id="tb-collapse" title="Collapse All"></button>
  </div>
  <div class="tree" id="tree" tabindex="0"></div>
  <div class="commit">
    <div class="amend-row">
      <label class="amend" title="Amend the previous commit (Alt+M)"><input type="checkbox" id="amend"> Amend</label>
      <button class="git-btn" id="git-menu" data-vscode-context='{"gitButton":true}' title="Git actions for the whole project">Git <span class="caret">▾</span></button>
    </div>
    <textarea id="message" data-vscode-context='{"webviewSection":"message","preventDefaultContextMenuItems":false}' placeholder="Commit Message" spellcheck="true"></textarea>
    <div class="error" id="error"></div>
    <div class="buttons">
      <button class="primary" id="commit" title="Commit (Ctrl+Enter)">Commit</button>
      <button class="secondary" id="commit-push" title="Commit and Push… (Ctrl+Alt+K)">Commit and Push…</button>
    </div>
  </div>`;

// A right-click that is not on a file is a right-click on the whole project: it opens the Git menu for its root.
document.body.dataset.vscodeContext = JSON.stringify({ webviewSection: 'project', preventDefaultContextMenuItems: true });

const tree = document.getElementById('tree') as HTMLDivElement;
const messageEl = document.getElementById('message') as HTMLTextAreaElement;
const amendEl = document.getElementById('amend') as HTMLInputElement;
const errorEl = document.getElementById('error') as HTMLDivElement;
const commitBtn = document.getElementById('commit') as HTMLButtonElement;
const commitPushBtn = document.getElementById('commit-push') as HTMLButtonElement;

function paintToolbar(): void {
  document.getElementById('tb-refresh')!.innerHTML = icon(refreshLight, refreshDark);
  document.getElementById('tb-rollback')!.innerHTML = icon(revertLight, revertDark);
  document.getElementById('tb-diff')!.innerHTML = icon(diffLight, diffDark);
  document.getElementById('tb-expand')!.innerHTML = icon(expandLight, expandDark);
  document.getElementById('tb-collapse')!.innerHTML = icon(collapseLight, collapseDark);
}

function plural(n: number): string {
  return `${n} file${n === 1 ? '' : 's'}`;
}

function buildRows(): Row[] {
  const out: Row[] = [];
  const multi = state.repos.length > 1;
  const section = (id: string, label: string, pick: (c: ChangeItem) => boolean, always: boolean) => {
    const all = state.repos.flatMap(r => r.changes.filter(pick));
    if (all.length === 0 && !always) return;
    const isCollapsed = collapsed.has(id);
    out.push({ id, depth: 0, kind: 'group', label, detail: plural(all.length), files: all, collapsed: isCollapsed });
    if (isCollapsed) return;
    for (const repo of state.repos) {
      const files = repo.changes.filter(pick);
      if (files.length === 0) continue;
      let depth = 1;
      if (multi) {
        const rid = `${id}/repo:${repo.root}`;
        const repoCollapsed = collapsed.has(rid);
        out.push({ id: rid, depth: 1, kind: 'repo', root: repo.root, label: repo.name, detail: `${repo.branch}  ${plural(files.length)}`, files, collapsed: repoCollapsed });
        if (repoCollapsed) continue;
        depth = 2;
      }
      for (const f of files) {
        const slash = f.path.lastIndexOf('/');
        out.push({ id: f.key, depth, kind: 'file', label: f.path.substring(slash + 1), detail: slash >= 0 ? f.path.substring(0, slash) : '', files: [f], item: f });
      }
    }
  };
  section('group:changes', 'Changes', c => c.status !== 'unversioned', true);
  section('group:unversioned', 'Unversioned Files', c => c.status === 'unversioned', false);
  return out;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
}

function render(): void {
  rows = buildRows();
  const scroll = tree.scrollTop;
  const html: string[] = [];
  rows.forEach((row, i) => {
    const checked = row.files.length > 0 && row.files.every(f => included.has(f.key));
    const some = !checked && row.files.some(f => included.has(f.key));
    const sel = selected.has(row.id) ? ' selected' : '';
    const pad = 4 + row.depth * 18;
    if (row.kind === 'file') {
      const item = row.item!;
      const ctx = JSON.stringify({ webviewSection: 'file', key: item.key, fileKind: item.status === 'unversioned' ? 'unversioned' : 'tracked', preventDefaultContextMenuItems: true });
      html.push(`<div class="row file${sel}" data-i="${i}" data-vscode-context='${esc(ctx)}' style="padding-left:${pad + 16}px" title="${esc(item.path)}">` +
        `<input type="checkbox" class="cb" ${checked ? 'checked' : ''}>` +
        `<span class="ficon">${icon(fileLight, fileDark)}</span>` +
        `<span class="name st-${item.status}">${esc(row.label)}</span>` +
        `<span class="detail">${esc(row.detail)}</span></div>`);
    } else {
      const ctx = row.root ? ` data-vscode-context='${esc(JSON.stringify({ webviewSection: 'project', root: row.root }))}'` : '';
      html.push(`<div class="row ${row.kind}${sel}" data-i="${i}"${ctx} style="padding-left:${pad}px">` +
        `<span class="twisty${row.collapsed ? '' : ' open'}">${icon(chevronLight, chevronDark)}</span>` +
        `<input type="checkbox" class="cb" ${checked ? 'checked' : ''} ${some ? 'data-some="1"' : ''} ${row.files.length === 0 ? 'disabled' : ''}>` +
        `<span class="name">${esc(row.label)}</span>` +
        `<span class="detail">${esc(row.detail)}</span></div>`);
    }
  });
  tree.innerHTML = html.join('');
  for (const cb of tree.querySelectorAll<HTMLInputElement>('input[data-some]')) cb.indeterminate = true;
  tree.scrollTop = scroll;

  amendEl.checked = state.amend;
  errorEl.textContent = state.error;
  errorEl.style.display = state.error ? 'block' : 'none';
  commitBtn.disabled = commitPushBtn.disabled = state.busy;
  commitBtn.textContent = state.amend ? 'Amend Commit' : 'Commit';
  commitPushBtn.textContent = state.amend ? 'Amend Commit and Push…' : 'Commit and Push…';
}

function saveUiState(): void {
  vscode.setState({ collapsed: [...collapsed] });
}

function rowById(id: string): Row | undefined {
  return rows.find(r => r.id === id);
}

/**
 * Rows are addressed by their index in the DOM, never by key: a key contains U+0000 as the separator,
 * and the HTML parser replaces that character inside attribute values.
 */
function rowOf(el: HTMLElement | null | undefined): Row | undefined {
  return el ? rows[Number(el.dataset.i)] : undefined;
}

function selectedFileKeys(): string[] {
  const keys = new Set<string>();
  for (const id of selected) for (const f of rowById(id)?.files ?? []) keys.add(f.key);
  return [...keys];
}

function setSelection(ids: string[], newAnchor?: string): void {
  selected = new Set(ids);
  if (newAnchor !== undefined) anchor = newAnchor;
  post({ type: 'selection', keys: selectedFileKeys() });
  for (const el of tree.querySelectorAll<HTMLElement>('.row')) el.classList.toggle('selected', selected.has(rowOf(el)?.id ?? ''));
}

function toggleInclude(row: Row): void {
  const allIn = row.files.length > 0 && row.files.every(f => included.has(f.key));
  // Space on a multi-selection applies to all selected rows, like IntelliJ.
  const targets = selected.has(row.id) && selected.size > 1 ? selectedFileKeys() : row.files.map(f => f.key);
  for (const k of targets) {
    if (allIn) included.delete(k);
    else included.add(k);
  }
  post({ type: 'include', keys: targets, included: !allIn });
  render();
}

function toggleCollapse(row: Row): void {
  if (collapsed.has(row.id)) collapsed.delete(row.id);
  else collapsed.add(row.id);
  saveUiState();
  render();
}

tree.addEventListener('click', e => {
  const target = e.target as HTMLElement;
  const row = rowOf(target.closest<HTMLElement>('.row'));
  if (!row) return;
  if (target.classList.contains('cb')) {
    e.preventDefault();
    toggleInclude(row);
    return;
  }
  if (target.closest('.twisty')) {
    toggleCollapse(row);
    return;
  }
  if (e.shiftKey && anchor) {
    const a = rows.findIndex(r => r.id === anchor);
    const b = rows.findIndex(r => r.id === row.id);
    if (a >= 0 && b >= 0) setSelection(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map(r => r.id));
  } else if (e.ctrlKey || e.metaKey) {
    const next = new Set(selected);
    if (next.has(row.id)) next.delete(row.id);
    else next.add(row.id);
    setSelection([...next], row.id);
  } else {
    setSelection([row.id], row.id);
    if (row.kind === 'file') post({ type: 'showDiff', key: row.id, preview: true });
  }
  tree.focus();
});

tree.addEventListener('dblclick', e => {
  const target = e.target as HTMLElement;
  if (target.classList.contains('cb')) return;
  const row = rowOf(target.closest<HTMLElement>('.row'));
  if (!row) return;
  if (row.kind === 'file') post({ type: 'showDiff', key: row.id });
  else toggleCollapse(row);
});

tree.addEventListener('contextmenu', e => {
  const row = rowOf((e.target as HTMLElement).closest<HTMLElement>('.row'));
  if (row && !selected.has(row.id)) setSelection([row.id], row.id);
}, true);

tree.addEventListener('keydown', e => {
  const current = anchor && rows.some(r => r.id === anchor) ? anchor : [...selected][0];
  const index = rows.findIndex(r => r.id === current);
  const row = rows[index];
  const move = (i: number) => {
    const next = rows[Math.max(0, Math.min(rows.length - 1, i))];
    if (!next) return;
    setSelection([next.id], next.id);
    tree.querySelector<HTMLElement>(`.row[data-i="${rows.indexOf(next)}"]`)?.scrollIntoView({ block: 'nearest' });
    if (next.kind === 'file') post({ type: 'showDiff', key: next.id, preview: true });
  };
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'ArrowDown') { e.preventDefault(); move(index + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); move(index - 1); }
  else if (e.key === 'Home') { e.preventDefault(); move(0); }
  else if (e.key === 'End') { e.preventDefault(); move(rows.length - 1); }
  else if (e.key === 'ArrowRight' && row && row.kind !== 'file') { e.preventDefault(); if (row.collapsed) toggleCollapse(row); else move(index + 1); }
  else if (e.key === 'ArrowLeft' && row) {
    e.preventDefault();
    if (row.kind !== 'file' && !row.collapsed) toggleCollapse(row);
    else {
      for (let i = index - 1; i >= 0; i--) if (rows[i].depth < row.depth) { move(i); break; }
    }
  }
  else if (e.key === ' ' && row) { e.preventDefault(); toggleInclude(row); }
  else if (mod && !e.altKey && e.key.toLowerCase() === 'd' && row?.kind === 'file') { e.preventDefault(); post({ type: 'showDiff', key: row.id }); }
  else if (e.key === 'Enter' && row?.kind === 'file') { e.preventDefault(); post({ type: 'showDiff', key: row.id }); }
  else if (e.key === 'F4' && row?.kind === 'file') { e.preventDefault(); post({ type: 'jumpToSource', key: row.id }); }
  else if (mod && e.altKey && e.key.toLowerCase() === 'a') { e.preventDefault(); post({ type: 'addToVcs', keys: selectedFileKeys() }); }
  else if (e.key === 'Delete') { e.preventDefault(); post({ type: 'delete', keys: selectedFileKeys() }); }
  else if (mod && e.key.toLowerCase() === 'a' && !e.altKey) { e.preventDefault(); setSelection(rows.map(r => r.id)); }
});

messageEl.addEventListener('input', () => {
  state.message = messageEl.value;
  post({ type: 'message', message: messageEl.value });
  if (state.error) { state.error = ''; errorEl.style.display = 'none'; }
});

// Shortcuts that IntelliJ offers anywhere inside the commit tool window.
document.addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); post({ type: 'commit', push: true }); }
  else if (mod && !e.altKey && e.key === 'Enter') { e.preventDefault(); post({ type: 'commit', push: false }); }
  else if (e.altKey && !mod && e.key.toLowerCase() === 'm') { e.preventDefault(); post({ type: 'amend', amend: !state.amend }); }
});

// The Git button opens the same menu as a right-click on the project: VS Code builds the context menu of a webview
// from the contextmenu event, so the button sends one from its own position.
document.getElementById('git-menu')!.addEventListener('click', e => {
  const btn = e.currentTarget as HTMLElement;
  const r = btn.getBoundingClientRect();
  btn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left, clientY: r.bottom }));
});
amendEl.addEventListener('change', () => post({ type: 'amend', amend: amendEl.checked }));
commitBtn.addEventListener('click', () => post({ type: 'commit', push: false }));
commitPushBtn.addEventListener('click', () => post({ type: 'commit', push: true }));
document.getElementById('tb-refresh')!.addEventListener('click', () => post({ type: 'refresh' }));
document.getElementById('tb-rollback')!.addEventListener('click', () => post({ type: 'rollback', keys: selectedFileKeys() }));
document.getElementById('tb-diff')!.addEventListener('click', () => {
  const first = rows.find(r => selected.has(r.id) && r.kind === 'file') ?? rows.find(r => r.kind === 'file');
  if (first) post({ type: 'showDiff', key: first.id });
});
document.getElementById('tb-expand')!.addEventListener('click', () => { collapsed.clear(); saveUiState(); render(); });
document.getElementById('tb-collapse')!.addEventListener('click', () => {
  for (const r of buildRows()) if (r.kind !== 'file') collapsed.add(r.id);
  collapsed.add('group:unversioned');
  saveUiState();
  render();
});

window.addEventListener('focus', () => post({ type: 'focus', focused: true }));
window.addEventListener('blur', () => post({ type: 'focus', focused: false }));

window.addEventListener('message', (e: MessageEvent<ToCommitWebview>) => {
  const m = e.data;
  if (m.type === 'state') {
    state = m.state;
    included = new Set(m.state.included);
    if (document.activeElement !== messageEl && messageEl.value !== m.state.message) messageEl.value = m.state.message;
    const ids = new Set(buildRows().map(r => r.id));
    selected = new Set([...selected].filter(id => ids.has(id)));
    render();
  } else if (m.type === 'focusMessage') {
    messageEl.focus();
    messageEl.select();
  } else if (m.type === 'setMessage') {
    messageEl.value = m.message;
    state.message = m.message;
  }
});

new MutationObserver(() => { paintToolbar(); render(); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
paintToolbar();
render();
post({ type: 'ready' });
