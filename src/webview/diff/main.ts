import './style.css';
import { configureWorker, defineTheme, isDarkTheme } from './monacoSetup.ts';
import { SideBySideViewer, applyPaletteCss } from './sideBySide.ts';
import type { ViewerHost, ViewerStatus } from './sideBySide.ts';
import { UnifiedViewer } from './unified.ts';
import type { DiffLoadMessage, DiffSettings, FromDiffWebview, HighlightPolicy, IgnorePolicy, ToDiffWebview, ViewerMode } from '../../protocol.ts';

import upLight from '../../../resources/icons/up.svg';
import upDark from '../../../resources/icons/up_dark.svg';
import downLight from '../../../resources/icons/down.svg';
import downDark from '../../../resources/icons/down_dark.svg';
import leftLight from '../../../resources/icons/left.svg';
import leftDark from '../../../resources/icons/left_dark.svg';
import rightLight from '../../../resources/icons/right.svg';
import rightDark from '../../../resources/icons/right_dark.svg';
import editLight from '../../../resources/icons/edit.svg';
import editDark from '../../../resources/icons/edit_dark.svg';
import collapseLight from '../../../resources/icons/collapseAll.svg';
import collapseDark from '../../../resources/icons/collapseAll_dark.svg';
import syncLight from '../../../resources/icons/synchronizeScrolling.svg';
import syncDark from '../../../resources/icons/synchronizeScrolling_dark.svg';
import chevronLight from '../../../resources/icons/chevronDown.svg';
import chevronDark from '../../../resources/icons/chevronDown_dark.svg';

declare function acquireVsCodeApi(): { postMessage(m: FromDiffWebview): void };
const vscode = acquireVsCodeApi();
const post = (m: FromDiffWebview) => vscode.postMessage(m);

// Labels from DiffBundle.properties (2026.1): option.ignore.policy.*, option.highlighting.policy.*, *.viewer
const IGNORE_LABELS: [IgnorePolicy, string][] = [
  ['DEFAULT', 'Do not ignore'],
  ['TRIM_WHITESPACES', 'Trim whitespaces'],
  ['IGNORE_WHITESPACES', 'Ignore whitespaces'],
  ['IGNORE_WHITESPACES_CHUNKS', 'Ignore whitespaces and empty lines'],
];
const HIGHLIGHT_LABELS: [HighlightPolicy, string][] = [
  ['BY_LINE', 'Highlight lines'],
  ['BY_WORD', 'Highlight words'],
  ['BY_WORD_SPLIT', 'Highlight split changes'],
  ['BY_CHAR', 'Highlight characters'],
  ['DO_NOT_HIGHLIGHT', 'Do not highlight'],
];
const MODE_LABELS: [ViewerMode, string][] = [
  ['side-by-side', 'Side-by-side viewer'],
  ['unified', 'Unified viewer'],
];

const app = document.getElementById('app')!;
app.innerHTML = `
  <div class="toolbar">
    <button class="tb" id="prev" title="Previous Difference (Shift+F7)"></button>
    <button class="tb" id="next" title="Next Difference (F7)"></button>
    <button class="tb" id="source" title="Jump to Source (F4)"></button>
    <span class="tb-sep"></span>
    <button class="tb" id="prevFile" title="Compare Previous File (Alt+Shift+Left)"></button>
    <button class="tb" id="nextFile" title="Compare Next File (Alt+Shift+Right)"></button>
    <span class="tb-sep"></span>
    <button class="combo" id="mode"></button>
    <button class="combo" id="ignore"></button>
    <button class="combo" id="highlight"></button>
    <button class="tb toggle" id="collapse" title="Collapse Unchanged Fragments"></button>
    <button class="tb toggle" id="sync" title="Synchronize Scrolling"></button>
    <span class="file" id="file"></span>
    <span class="spacer"></span>
    <span class="status" id="status"></span>
  </div>
  <div class="viewers" id="viewers"></div>
  <div class="hint" id="hint"></div>
  <div class="menu" id="menu"></div>`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const viewersEl = $('viewers');
const statusEl = $('status');
const fileEl = $('file');
const hintEl = $('hint');
const menuEl = $('menu');

let last: DiffLoadMessage | undefined;
let settings: DiffSettings | undefined;
let sideBySide: SideBySideViewer | undefined;
let unified: UnifiedViewer | undefined;
let pendingScroll: 'first' | 'last' = 'first';
let hint: { delta: number; at: number } | undefined;

const icon = (light: string, dark: string) => (isDarkTheme() ? dark : light);

const host: ViewerHost = {
  onEdit(text: string) {
    if (!last) return;
    last.right.text = text;
    post({ type: 'edit', requestId: last.requestId, text });
  },
  onStatus(status: ViewerStatus) {
    // diff.count.differences.status.text
    statusEl.textContent = status.highlightingOff || status.notCompared ? '' : status.differences === 0 ? 'No differences'
      : status.differences === 1 ? '1 difference' : `${status.differences} differences`;
    if (last) post({ type: 'rendered', requestId: last.requestId, differences: status.differences });
  },
};

function active(): SideBySideViewer | UnifiedViewer | undefined {
  return settings?.mode === 'unified' ? unified : sideBySide;
}

function paintToolbar(): void {
  $('prev').innerHTML = icon(upLight, upDark);
  $('next').innerHTML = icon(downLight, downDark);
  $('source').innerHTML = icon(editLight, editDark);
  $('prevFile').innerHTML = icon(leftLight, leftDark);
  $('nextFile').innerHTML = icon(rightLight, rightDark);
  $('collapse').innerHTML = icon(collapseLight, collapseDark);
  $('sync').innerHTML = icon(syncLight, syncDark);
  if (!settings) return;
  const chevron = `<span class="chev">${icon(chevronLight, chevronDark)}</span>`;
  const label = <T>(list: [T, string][], v: T) => list.find(e => e[0] === v)?.[1] ?? '';
  $('mode').innerHTML = label(MODE_LABELS, settings.mode) + chevron;
  $('ignore').innerHTML = label(IGNORE_LABELS, settings.ignore) + chevron;
  $('highlight').innerHTML = label(HIGHLIGHT_LABELS, settings.highlight) + chevron;
  $('collapse').classList.toggle('on', settings.collapse);
  $('sync').classList.toggle('on', settings.syncScroll);
  $('sync').style.display = settings.mode === 'unified' ? 'none' : '';
  const multi = !!last && last.count > 1;
  ($('prevFile') as HTMLButtonElement).disabled = !last || last.index === 0;
  ($('nextFile') as HTMLButtonElement).disabled = !last || last.index >= last.count - 1;
  $('prevFile').style.display = $('nextFile').style.display = multi ? '' : 'none';
  if (last) {
    fileEl.innerHTML = '';
    const name = document.createElement('span');
    name.className = 'file-name';
    name.textContent = last.name;
    const dir = document.createElement('span');
    dir.className = 'file-dir';
    dir.textContent = last.dir + (multi ? `  (${last.index + 1}/${last.count})` : '');
    fileEl.append(name, dir);
  }
}

function showContent(): void {
  if (!last || !settings) return;
  const msg = { ...last, settings };
  if (settings.mode === 'unified') {
    unified ??= new UnifiedViewer(viewersEl, host, msg.editor, settings);
    sideBySide?.setVisible(false);
    unified.setVisible(true);
    unified.setContent(msg, pendingScroll);
  } else {
    sideBySide ??= new SideBySideViewer(viewersEl, host, msg.editor, settings);
    unified?.setVisible(false);
    sideBySide.setVisible(true);
    sideBySide.setContent(msg, pendingScroll);
  }
  pendingScroll = 'first';
  paintToolbar();
}

function updateSettings(patch: Partial<DiffSettings>): void {
  if (!settings) return;
  const modeChanged = patch.mode !== undefined && patch.mode !== settings.mode;
  settings = { ...settings, ...patch };
  post({ type: 'settings', settings });
  if (modeChanged) showContent();
  else active()?.applySettings(settings);
  paintToolbar();
}

function showHint(text: string): void {
  hintEl.textContent = text;
  hintEl.classList.add('visible');
  window.setTimeout(() => hintEl.classList.remove('visible'), 2500);
}

/** F7 / Shift+F7. At the last difference: "Press again to go to the next file" (CrossFilePrevNextDifferenceIterableSupport). */
function navigate(delta: number): void {
  const viewer = active();
  if (!viewer || !last) return;
  const moved = delta > 0 ? viewer.goNext() : viewer.goPrev();
  if (moved) { hint = undefined; return; }
  const target = last.index + delta;
  if (target < 0 || target >= last.count) return;
  const now = Date.now();
  if (hint && hint.delta === delta && now - hint.at < 3000) {
    hint = undefined;
    pendingScroll = delta > 0 ? 'first' : 'last';
    post({ type: 'navFile', delta });
  } else {
    hint = { delta, at: now };
    showHint(delta > 0 ? 'Press again to go to the next file' : 'Press again to go to the previous file');
  }
}

function jumpToSource(): void {
  const p = active()?.caretPosition();
  if (p) post({ type: 'jumpToSource', line: p.line, column: p.column });
}

function openMenu<T>(anchor: HTMLElement, items: [T, string][], current: T, choose: (v: T) => void): void {
  menuEl.innerHTML = '';
  for (const [value, label] of items) {
    const item = document.createElement('div');
    item.className = 'menu-item' + (value === current ? ' checked' : '');
    item.textContent = label;
    item.addEventListener('mousedown', e => { e.preventDefault(); closeMenu(); choose(value); });
    menuEl.appendChild(item);
  }
  const rect = anchor.getBoundingClientRect();
  menuEl.style.left = `${rect.left}px`;
  menuEl.style.top = `${rect.bottom + 2}px`;
  menuEl.classList.add('visible');
}

function closeMenu(): void {
  menuEl.classList.remove('visible');
}

document.addEventListener('mousedown', e => {
  if (!(e.target as HTMLElement).closest('.combo')) closeMenu();
});
window.addEventListener('blur', closeMenu);

$('prev').addEventListener('click', () => navigate(-1));
$('next').addEventListener('click', () => navigate(1));
$('source').addEventListener('click', jumpToSource);
$('prevFile').addEventListener('click', () => post({ type: 'navFile', delta: -1 }));
$('nextFile').addEventListener('click', () => post({ type: 'navFile', delta: 1 }));
$('mode').addEventListener('click', e => settings && openMenu(e.currentTarget as HTMLElement, MODE_LABELS, settings.mode, v => updateSettings({ mode: v })));
$('ignore').addEventListener('click', e => settings && openMenu(e.currentTarget as HTMLElement, IGNORE_LABELS, settings.ignore, v => updateSettings({ ignore: v })));
$('highlight').addEventListener('click', e => settings && openMenu(e.currentTarget as HTMLElement, HIGHLIGHT_LABELS, settings.highlight, v => updateSettings({ highlight: v })));
$('collapse').addEventListener('click', () => settings && updateSettings({ collapse: !settings.collapse }));
$('sync').addEventListener('click', () => settings && updateSettings({ syncScroll: !settings.syncScroll }));

window.addEventListener('message', (e: MessageEvent<ToDiffWebview>) => {
  const m = e.data;
  try {
    switch (m.type) {
      case 'load':
        configureWorker(m.workerUri);
        defineTheme();
        applyPaletteCss();
        last = m;
        settings = m.settings;
        showContent();
        if (m.takeFocus) active()?.focus();
        break;
      case 'sideChanged':
        if (!last || m.requestId !== last.requestId) break;
        {
          const sideData = m.side === 'left' ? last.left : last.right;
          const existed = sideData.text !== null;
          sideData.text = m.text;
          // A side that appears or disappears changes the layout: reload.
          if (existed !== (m.text !== null)) showContent();
          else if (m.text !== null) active()?.updateSide(m.side, m.text);
        }
        break;
      case 'command':
        if (m.command === 'next') navigate(1);
        else if (m.command === 'prev') navigate(-1);
        else if (m.command === 'applyLeft') active()?.applyLeftAtCaret();
        else if (m.command === 'jumpToSource') jumpToSource();
        break;
      case 'editorOptions':
        if (last) last.editor = m.editor;
        sideBySide?.setEditorOptions(m.editor);
        unified?.setEditorOptions(m.editor);
        break;
    }
  } catch (err) {
    post({ type: 'error', message: `Diff viewer: ${(err as Error).message}` });
    throw err;
  }
});

new MutationObserver(() => {
  defineTheme();
  applyPaletteCss();
  paintToolbar();
  sideBySide?.themeChanged();
  unified?.themeChanged();
}).observe(document.body, { attributes: true, attributeFilter: ['class'] });

window.addEventListener('error', e => post({ type: 'error', message: `Diff viewer: ${e.message}` }));

// Handle for the browser harness and for debugging from the webview developer tools.
(window as any).__jetlagDiff = { active };

paintToolbar();
post({ type: 'ready' });
