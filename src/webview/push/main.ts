import './style.css';
import type { FromPushWebview, PushCommitItem, PushDiffFile, PushRepoState, PushViewState, ToPushWebview } from '../../protocol.ts';
import fileLight from '../../../resources/icons/text.svg';
import fileDark from '../../../resources/icons/text_dark.svg';
import chevronLight from '../../../resources/icons/chevronRight.svg';
import chevronDark from '../../../resources/icons/chevronRight_dark.svg';
import chevronDown from '../../../resources/icons/chevronDown_dark.svg';

declare function acquireVsCodeApi(): { postMessage(m: FromPushWebview): void; getState(): any; setState(s: any): void };
const vscode = acquireVsCodeApi();
const post = (m: FromPushWebview) => vscode.postMessage(m);

const isDark = () => document.body.classList.contains('vscode-dark') || document.body.classList.contains('vscode-high-contrast');
const icon = (light: string, dark: string) => (isDark() ? dark : light);

interface Row {
  id: string;
  kind: 'repo' | 'commit' | 'note';
  repo: PushRepoState;
  commit?: PushCommitItem;
  text?: string;
}

interface FileRow {
  repoName: string;
  status: 'A' | 'M' | 'D';
  diff: PushDiffFile;
}

let state: PushViewState | undefined;
const collapsed = new Set<string>();
/** Repositories unchecked in the window (only offered when there are several). */
const excluded = new Set<string>();
let selected = new Set<string>();
let anchor: string | undefined;
let rows: Row[] = [];
let files: FileRow[] = [];
let selectedFile = -1;
/** Collapsed folders of the files tree. */
const collapsedDirs = new Set<string>();

interface Dir { dirs: Map<string, Dir>; files: FileRow[]; count: number }

const folderIcon = '<svg viewBox="0 0 16 16" fill="none"><path d="M1.5 4.5a1 1 0 0 1 1-1h3.1l1.5 1.5h6.4a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" stroke="currentColor" stroke-opacity="0.7"/></svg>';
const repoIcon = '<svg viewBox="0 0 16 16" fill="none"><path d="M1.5 4.5a1 1 0 0 1 1-1h3.1l1.5 1.5h6.4a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" stroke="currentColor" stroke-opacity="0.7"/><rect x="8" y="8" width="5" height="4" rx="1" fill="#3574f0"/></svg>';
/** Root of the repository whose target branch is being edited. */
let editing: string | undefined;
let editValue = '';
let confirmForce = false;

const app = document.getElementById('app')!;
app.innerHTML = `
  <div class="title" id="title">Push Commits</div>
  <div class="split">
    <div class="pane left" id="left"><div class="tree" id="commits" tabindex="0"></div></div>
    <div class="splitter" id="splitter"></div>
    <div class="pane right">
      <div class="pane-head" id="files-head"></div>
      <div class="tree files" id="files" tabindex="0"></div>
    </div>
  </div>
  <div class="error" id="error"></div>
  <div class="footer" id="footer">
    <label title="Push all tags as well"><input type="checkbox" id="tags"> Push tags</label>
    <span class="spacer"></span>
    <div class="split-btn">
      <button class="primary" id="push" title="Push (Ctrl+Enter)">Push</button>
      <button class="primary" id="push-more" title="More push options">${chevronDown}</button>
      <div class="menu" id="menu"><div class="menu-item" id="force">Force Push…</div></div>
    </div>
    <button class="secondary" id="cancel" title="Cancel (Esc)">Cancel</button>
  </div>
  <div class="footer" id="confirm-bar" style="display:none">
    <span class="confirm" id="confirm-text"></span>
    <button class="danger" id="confirm-force">Force Push</button>
    <button class="secondary" id="confirm-cancel">Cancel</button>
  </div>`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const titleEl = $('title');
const leftEl = $('left');
const commitsEl = $('commits');
const filesEl = $('files');
const filesHead = $('files-head');
const errorEl = $('error');
const tagsEl = $<HTMLInputElement>('tags');
const pushBtn = $<HTMLButtonElement>('push');
const pushMoreBtn = $<HTMLButtonElement>('push-more');
const menuEl = $('menu');
const footerEl = $('footer');
const confirmBar = $('confirm-bar');

const savedWidth = vscode.getState()?.leftWidth;
if (typeof savedWidth === 'number') leftEl.style.width = `${savedWidth}px`;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

const repos = () => state?.repos ?? [];
const canTarget = (r: PushRepoState) => !!r.branch && !!r.remote && !!r.target;
/** Repositories a push would go to. */
const pushable = () => repos().filter(r => canTarget(r) && !excluded.has(r.root));
const commitId = (r: PushRepoState, c: PushCommitItem) => `c:${r.root}\n${c.hash}`;

function buildRows(): Row[] {
  const out: Row[] = [];
  for (const repo of repos()) {
    out.push({ id: `r:${repo.root}`, kind: 'repo', repo });
    if (collapsed.has(repo.root)) continue;
    for (const c of repo.commits) out.push({ id: commitId(repo, c), kind: 'commit', repo, commit: c });
    if (repo.more) out.push({ id: `m:${repo.root}`, kind: 'note', repo, text: 'More commits are not shown…' });
    else if (repo.commits.length === 0 && canTarget(repo)) {
      out.push({ id: `n:${repo.root}`, kind: 'note', repo, text: repo.isNew ? 'No new commits; the branch will be created on the remote' : 'No commits to push' });
    }
  }
  return out;
}

function selectedCommits(repo: PushRepoState): PushCommitItem[] {
  if (selected.has(`r:${repo.root}`)) return repo.commits;
  return repo.commits.filter(c => selected.has(commitId(repo, c)));
}

/** Files of the selected commits; several commits are shown as one change, from before the oldest to after the newest. */
function buildFiles(): FileRow[] {
  const out: FileRow[] = [];
  for (const repo of repos()) {
    const commits = selectedCommits(repo); // newest first
    const byPath = new Map<string, { first: PushCommitItem; firstStatus: string; last: PushCommitItem; lastStatus: string }>();
    for (let i = commits.length - 1; i >= 0; i--) {
      for (const f of commits[i].files) {
        const e = byPath.get(f.path);
        if (e) { e.last = commits[i]; e.lastStatus = f.status; }
        else byPath.set(f.path, { first: commits[i], firstStatus: f.status, last: commits[i], lastStatus: f.status });
      }
    }
    for (const [path, e] of byPath) {
      const added = e.firstStatus === 'A';
      const deleted = e.lastStatus === 'D';
      if (added && deleted) continue; // created and removed again within the selection
      out.push({
        repoName: repo.name,
        status: added ? 'A' : deleted ? 'D' : 'M',
        diff: {
          root: repo.root,
          path,
          leftRev: added ? undefined : `${e.first.hash}^`,
          rightRev: deleted ? undefined : e.last.hash,
          leftTitle: added ? '' : `${e.first.shortHash}^`,
          rightTitle: deleted ? '' : e.last.shortHash,
        },
      });
    }
  }
  const base = (p: string) => p.substring(p.lastIndexOf('/') + 1);
  return out.sort((a, b) => base(a.diff.path).localeCompare(base(b.diff.path)) || a.diff.path.localeCompare(b.diff.path));
}

function repoRowHtml(repo: PushRepoState, i: number, sel: string): string {
  const multi = repos().length > 1;
  let h = `<div class="row repo${sel}" data-i="${i}">` +
    `<span class="twisty${collapsed.has(repo.root) ? '' : ' open'}">${icon(chevronLight, chevronDark)}</span>`;
  if (multi) h += `<input type="checkbox" class="cb" ${canTarget(repo) ? (excluded.has(repo.root) ? '' : 'checked') : 'disabled'}>` +
    `<span class="repo-name">${esc(repo.name)}</span>`;
  if (!repo.branch) return `${h}<span class="branch">Detached HEAD</span><span class="count">check out a branch to push</span></div>`;
  h += `<span class="branch">${esc(repo.branch)}</span>`;
  if (!repo.remote) return `${h}<span class="count">no remote is defined for this repository</span></div>`;
  h += '<span class="arrow">→</span>';
  if (repo.remotes.length > 1) {
    h += `<select class="remote-select" title="Remote">${repo.remotes.map(r => `<option${r === repo.remote ? ' selected' : ''}>${esc(r)}</option>`).join('')}</select>`;
  } else {
    h += `<span class="remote" title="Remote">${esc(repo.remote)}</span>`;
  }
  h += '<span class="sep">:</span>';
  if (editing === repo.root) h += `<input class="target-input" spellcheck="false" value="${esc(editValue)}">`;
  else h += `<span class="target" title="Click to change the target branch (F2)">${esc(repo.target)}</span>`;
  if (repo.isNew) h += '<span class="tag" title="The branch does not exist on the remote yet">New</span>';
  if (repo.commits.length > 0) h += `<span class="count">${plural(repo.commits.length, 'commit')}${repo.more ? '+' : ''}</span>`;
  return `${h}</div>`;
}

function renderCommits(): void {
  rows = buildRows();
  const scroll = commitsEl.scrollTop;
  const multi = repos().length > 1;
  const html: string[] = [];
  rows.forEach((row, i) => {
    const sel = selected.has(row.id) ? ' selected' : '';
    if (row.kind === 'repo') html.push(repoRowHtml(row.repo, i, sel));
    else if (row.kind === 'commit') {
      const c = row.commit!;
      html.push(`<div class="row commit${sel}" data-i="${i}" style="padding-left:${multi ? 38 : 16}px" title="${esc(`${c.shortHash}  ${c.author}  ${c.date}\n${c.subject}`)}">` +
        `<span class="dot"></span><span class="name">${esc(c.subject)}</span>` +
        `<span class="detail">${esc(c.author)}, ${esc(c.date)}</span></div>`);
    } else {
      html.push(`<div class="row note" style="padding-left:${multi ? 38 : 16}px"><span class="dot" style="visibility:hidden"></span>${esc(row.text!)}</div>`);
    }
  });
  commitsEl.innerHTML = html.length > 0 ? html.join('') : '<div class="empty">Loading…</div>';
  commitsEl.scrollTop = scroll;
  const input = commitsEl.querySelector<HTMLInputElement>('.target-input');
  if (input && document.activeElement !== input) { input.focus(); input.select(); }
}

function renderFiles(): void {
  files = buildFiles();
  if (selectedFile >= files.length) selectedFile = files.length - 1;
  const count = repos().reduce((n, r) => n + selectedCommits(r).length, 0);
  filesHead.textContent = count === 0 ? 'Select commits to see the files they change'
    : `${plural(files.length, 'file')} changed in ${plural(count, 'commit')}`;
  if (state && repos().every(r => r.commits.length === 0)) {
    // Nothing is outgoing anywhere: say so plainly instead of leaving the pane blank.
    const targets = repos().filter(canTarget);
    const where = targets.length === 1 ? `All commits of ${targets[0].branch} are already on ${targets[0].remote}/${targets[0].target}.`
      : 'All commits are already on the remote.';
    const fresh = targets.some(r => r.isNew);
    filesHead.textContent = '';
    filesEl.innerHTML = '<div class="nothing">' +
      `<div class="nothing-title">${fresh ? 'No new commits' : 'Nothing to push'}</div>` +
      `<div>${esc(fresh ? 'Push creates the branch on the remote.' : targets.length > 0 ? where : 'There is no branch that can be pushed.')}</div>` +
      '<div class="nothing-hint">Changes that are not committed yet are not pushed: commit them first (Ctrl+K).</div></div>';
    return;
  }
  const scroll = filesEl.scrollTop;
  // Like IntelliJ: repository > folders > files, a chain of folders with nothing else in it shown as one row.
  const ordered: FileRow[] = [];
  const html: string[] = [];
  const dirRow = (id: string, depth: number, label: string, detail: string, count: number, repo: boolean): boolean => {
    const closed = collapsedDirs.has(id);
    html.push(`<div class="row dir" data-dir="${esc(id)}" style="padding-left:${6 + depth * 18}px">` +
      `<span class="twisty${closed ? '' : ' open'}">${icon(chevronLight, chevronDark)}</span>` +
      `<span class="ficon">${repo ? repoIcon : folderIcon}</span><span class="name${repo ? ' repo-root' : ''}">${esc(label)}</span>` +
      `<span class="detail">${plural(count, 'file')}${detail ? `  ${esc(detail)}` : ''}</span></div>`);
    return !closed;
  };
  const emit = (dir: Dir, id: string, depth: number) => {
    for (const name of [...dir.dirs.keys()].sort((x, y) => x.localeCompare(y))) {
      let child = dir.dirs.get(name)!;
      let label = name;
      while (child.files.length === 0 && child.dirs.size === 1) {
        const [n, d] = [...child.dirs][0];
        label += `/${n}`;
        child = d;
      }
      const cid = `${id}/${label}`;
      if (dirRow(cid, depth, label, '', child.count, false)) emit(child, cid, depth + 1);
      else hide(child);
    }
    for (const f of dir.files.sort((x, y) => x.diff.path.localeCompare(y.diff.path))) {
      const i = ordered.push(f) - 1;
      html.push(`<div class="row file${i === selectedFile ? ' selected' : ''}" data-i="${i}" title="${esc(f.diff.path)}" style="padding-left:${6 + depth * 18 + 16}px">` +
        `<span class="ficon">${icon(fileLight, fileDark)}</span>` +
        `<span class="name st-${f.status}">${esc(f.diff.path.substring(f.diff.path.lastIndexOf('/') + 1))}</span></div>`);
    }
  };
  // Files under a collapsed folder stay in the list (the diff window walks through all of them), after the visible ones.
  const hidden: FileRow[] = [];
  const hide = (dir: Dir) => { hidden.push(...dir.files); for (const d of dir.dirs.values()) hide(d); };
  for (const repo of repos()) {
    const mine = files.filter(f => f.diff.root === repo.root);
    if (mine.length === 0) continue;
    const top: Dir = { dirs: new Map(), files: [], count: 0 };
    for (const f of mine) {
      let dir = top;
      dir.count++;
      const parts = f.diff.path.split('/');
      for (const part of parts.slice(0, -1)) {
        let next = dir.dirs.get(part);
        if (!next) dir.dirs.set(part, next = { dirs: new Map(), files: [], count: 0 });
        next.count++;
        dir = next;
      }
      dir.files.push(f);
    }
    const id = `r:${repo.root}`;
    if (dirRow(id, 0, repo.name, repo.name, mine.length, true)) emit(top, id, 1);
    else hide(top);
  }
  files = [...ordered, ...hidden];
  if (selectedFile >= ordered.length) selectedFile = ordered.length - 1;
  filesEl.innerHTML = html.join('');
  filesEl.scrollTop = scroll;
}

function renderFooter(): void {
  const busy = !!state?.busy;
  const targets = pushable();
  const single = repos().length === 1 ? repos()[0] : undefined;
  titleEl.innerHTML = single ? `Push Commits to ${esc(single.name)}` : 'Push Commits';
  errorEl.textContent = state?.error ?? '';
  errorEl.style.display = state?.error ? 'block' : 'none';
  const something = targets.some(r => r.commits.length > 0 || r.isNew) || (tagsEl.checked && targets.length > 0);
  pushBtn.disabled = busy || !state || !something;
  pushBtn.textContent = busy ? 'Pushing…' : 'Push';
  pushMoreBtn.disabled = busy || targets.length === 0;
  tagsEl.disabled = busy;
  if (busy || targets.length === 0) { confirmForce = false; menuEl.classList.remove('open'); }
  footerEl.style.display = confirmForce ? 'none' : 'flex';
  confirmBar.style.display = confirmForce ? 'flex' : 'none';
  if (confirmForce) {
    const what = targets.length === 1 ? `${targets[0].branch} to ${targets[0].remote}/${targets[0].target}` : `${targets.length} repositories`;
    $('confirm-text').textContent = `Force push ${what}? Commits on the remote that are not in your branch will be overwritten.`;
  }
}

function render(): void {
  renderCommits();
  renderFiles();
  renderFooter();
}

function rowOf(el: HTMLElement | null | undefined): Row | undefined {
  return el ? rows[Number(el.dataset.i)] : undefined;
}

function setSelection(ids: string[], newAnchor?: string): void {
  selected = new Set(ids);
  if (newAnchor !== undefined) anchor = newAnchor;
  for (const el of commitsEl.querySelectorAll<HTMLElement>('.row[data-i]')) el.classList.toggle('selected', selected.has(rowOf(el)?.id ?? ''));
  selectedFile = -1;
  renderFiles();
}

function toggleCollapse(repo: PushRepoState): void {
  if (collapsed.has(repo.root)) collapsed.delete(repo.root);
  else collapsed.add(repo.root);
  renderCommits();
}

function toggleExcluded(repo: PushRepoState): void {
  if (!canTarget(repo)) return;
  if (excluded.has(repo.root)) excluded.delete(repo.root);
  else excluded.add(repo.root);
  renderCommits();
  renderFooter();
}

// ---------- target branch ----------

function startEdit(repo: PushRepoState): void {
  if (!canTarget(repo) || state?.busy) return;
  editing = repo.root;
  editValue = repo.target;
  renderCommits();
}

function finishEdit(apply: boolean): void {
  const repo = repos().find(r => r.root === editing);
  editing = undefined;
  const target = editValue.trim();
  if (apply && repo && target !== repo.target && /^[^\s~^:?*[\\]+$/.test(target) && !target.startsWith('-') && !target.endsWith('/')) {
    post({ type: 'setTarget', root: repo.root, remote: repo.remote, target });
  }
  renderCommits();
  commitsEl.focus();
}

commitsEl.addEventListener('input', e => {
  const t = e.target as HTMLElement;
  if (t.classList.contains('target-input')) editValue = (t as HTMLInputElement).value;
});
commitsEl.addEventListener('focusout', e => {
  if ((e.target as HTMLElement).classList.contains('target-input') && editing) finishEdit(true);
});
commitsEl.addEventListener('change', e => {
  const t = e.target as HTMLElement;
  const row = rowOf(t.closest<HTMLElement>('.row'));
  if (row && t.classList.contains('remote-select')) post({ type: 'setTarget', root: row.repo.root, remote: (t as HTMLSelectElement).value, target: row.repo.target });
});

// ---------- commits tree ----------

commitsEl.addEventListener('click', e => {
  const target = e.target as HTMLElement;
  const row = rowOf(target.closest<HTMLElement>('.row'));
  if (!row) return;
  if (target.closest('.target-input, .remote-select')) return;
  if (target.classList.contains('cb')) { toggleExcluded(row.repo); return; }
  if (target.closest('.twisty')) { toggleCollapse(row.repo); return; }
  const index = rows.indexOf(row);
  if (e.shiftKey && anchor) {
    const a = rows.findIndex(r => r.id === anchor);
    if (a >= 0) setSelection(rows.slice(Math.min(a, index), Math.max(a, index) + 1).filter(r => r.kind !== 'note').map(r => r.id));
  } else if (e.ctrlKey || e.metaKey) {
    const next = new Set(selected);
    if (next.has(row.id)) next.delete(row.id);
    else next.add(row.id);
    setSelection([...next], row.id);
  } else {
    setSelection([row.id], row.id);
  }
  if (target.classList.contains('target')) startEdit(row.repo);
  else commitsEl.focus();
});

commitsEl.addEventListener('dblclick', e => {
  const target = e.target as HTMLElement;
  if (target.closest('.cb, .twisty, .target, .target-input, .remote-select')) return;
  const row = rowOf(target.closest<HTMLElement>('.row'));
  if (row?.kind === 'repo') toggleCollapse(row.repo);
});

commitsEl.addEventListener('keydown', e => {
  const t = e.target as HTMLElement;
  if (t.classList.contains('target-input')) {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); finishEdit(true); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finishEdit(false); }
    return;
  }
  if (t.classList.contains('remote-select')) return;
  const current = anchor && rows.some(r => r.id === anchor) ? anchor : [...selected][0];
  const index = rows.findIndex(r => r.id === current);
  const row = rows[index];
  const move = (from: number, step: number) => {
    let i = Math.max(0, Math.min(rows.length - 1, from));
    while (rows[i]?.kind === 'note') i += step;
    const next = rows[i];
    if (!next) return;
    setSelection([next.id], next.id);
    commitsEl.querySelector<HTMLElement>(`.row[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest' });
  };
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'ArrowDown') { e.preventDefault(); move(index + 1, 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); move(index - 1, -1); }
  else if (e.key === 'Home') { e.preventDefault(); move(0, 1); }
  else if (e.key === 'End') { e.preventDefault(); move(rows.length - 1, -1); }
  else if (e.key === 'ArrowRight' && row?.kind === 'repo') { e.preventDefault(); if (collapsed.has(row.repo.root)) toggleCollapse(row.repo); else move(index + 1, 1); }
  else if (e.key === 'ArrowLeft' && row) {
    e.preventDefault();
    if (row.kind === 'repo') { if (!collapsed.has(row.repo.root)) toggleCollapse(row.repo); }
    else move(rows.findIndex(r => r.id === `r:${row.repo.root}`), -1);
  }
  else if (e.key === ' ' && row && repos().length > 1) { e.preventDefault(); toggleExcluded(row.repo); }
  else if (e.key === 'F2' && row) { e.preventDefault(); startEdit(row.repo); }
  else if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); setSelection(rows.filter(r => r.kind !== 'note').map(r => r.id)); }
});

// ---------- files ----------

function selectFile(i: number): void {
  const shown = filesEl.querySelectorAll('.row.file').length;
  if (shown === 0) return;
  selectedFile = Math.max(0, Math.min(shown - 1, i));
  for (const el of filesEl.querySelectorAll<HTMLElement>('.row.file')) el.classList.toggle('selected', Number(el.dataset.i) === selectedFile);
  filesEl.querySelector<HTMLElement>(`.row[data-i="${selectedFile}"]`)?.scrollIntoView({ block: 'nearest' });
}

function openDiff(i: number): void {
  if (i >= 0 && i < files.length) post({ type: 'showDiff', files: files.map(f => f.diff), index: i });
}

filesEl.addEventListener('click', e => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('.row');
  const dir = el?.dataset.dir;
  if (dir !== undefined) {
    if (collapsedDirs.has(dir)) collapsedDirs.delete(dir);
    else collapsedDirs.add(dir);
    renderFiles();
  } else if (el) selectFile(Number(el.dataset.i));
  filesEl.focus();
});
filesEl.addEventListener('dblclick', e => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('.row.file');
  if (el) openDiff(Number(el.dataset.i));
});
filesEl.addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'ArrowDown') { e.preventDefault(); selectFile(selectedFile + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); selectFile(selectedFile - 1); }
  else if (e.key === 'Home') { e.preventDefault(); selectFile(0); }
  else if (e.key === 'End') { e.preventDefault(); selectFile(files.length - 1); }
  else if ((e.key === 'Enter' && !mod) || e.key === 'F4' || (mod && !e.altKey && e.key.toLowerCase() === 'd')) { e.preventDefault(); openDiff(selectedFile); }
});

// ---------- buttons ----------

function doPush(force: boolean): void {
  const roots = pushable().map(r => r.root);
  if (roots.length === 0 || state?.busy) return;
  confirmForce = false;
  post({ type: 'push', roots, tags: tagsEl.checked, force });
}

pushBtn.addEventListener('click', () => doPush(false));
pushMoreBtn.addEventListener('click', e => { e.stopPropagation(); menuEl.classList.toggle('open'); });
$('force').addEventListener('click', () => { menuEl.classList.remove('open'); confirmForce = true; renderFooter(); $('confirm-cancel').focus(); });
$('confirm-force').addEventListener('click', () => doPush(true));
$('confirm-cancel').addEventListener('click', () => { confirmForce = false; renderFooter(); });
$('cancel').addEventListener('click', () => post({ type: 'cancel' }));
tagsEl.addEventListener('change', renderFooter);
document.addEventListener('click', () => menuEl.classList.remove('open'));

document.addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'Escape') {
    e.preventDefault();
    if (menuEl.classList.contains('open')) menuEl.classList.remove('open');
    else if (confirmForce) { confirmForce = false; renderFooter(); }
    else post({ type: 'cancel' });
  } else if (mod && !e.altKey && e.key === 'Enter') {
    e.preventDefault();
    if (!pushBtn.disabled && !confirmForce) doPush(false);
  }
});

// ---------- splitter ----------

const splitter = $('splitter');
splitter.addEventListener('mousedown', e => {
  e.preventDefault();
  splitter.classList.add('drag');
  const startX = e.clientX;
  const startWidth = leftEl.getBoundingClientRect().width;
  const onMove = (ev: MouseEvent) => {
    const width = Math.max(160, Math.min(window.innerWidth - 160, startWidth + ev.clientX - startX));
    leftEl.style.width = `${width}px`;
  };
  const onUp = () => {
    splitter.classList.remove('drag');
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    vscode.setState({ leftWidth: leftEl.getBoundingClientRect().width });
  };
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
});

window.addEventListener('message', (e: MessageEvent<ToPushWebview>) => {
  const m = e.data;
  if (m.type !== 'state') return;
  const first = !state;
  state = m.state;
  const ids = new Set(buildRows().filter(r => r.kind !== 'note').map(r => r.id));
  selected = new Set([...selected].filter(id => ids.has(id)));
  // Like IntelliJ: the repository node is selected, so all outgoing changes are listed.
  if (selected.size === 0 && repos().length > 0) { selected = new Set([`r:${repos()[0].root}`]); anchor = `r:${repos()[0].root}`; }
  if (editing && !repos().some(r => r.root === editing)) editing = undefined;
  render();
  if (first) commitsEl.focus();
});

new MutationObserver(() => render()).observe(document.body, { attributes: true, attributeFilter: ['class'] });
render();
post({ type: 'ready' });
