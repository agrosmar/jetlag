// Side-by-side diff viewer. The behavior follows IntelliJ's SimpleDiffViewer (tag idea/261.25134.95):
//   highlighting        SimpleDiffChangeUi, DiffDrawUtil.LineHighlighterBuilder / InlineHighlighterBuilder
//   gutter + divider    DiffLineMarkerRenderer, DiffDividerDrawUtil.DividerPolygon, DiffDrawUtil.drawCurveTrapezium
//   scrolling           SyncScrollSupport.ScrollHelper, BaseSyncScrollable.transferLine, getTargetOffsets
//   navigation          PrevNextDifferenceIterableBase
//   folding             FoldingModelSupport, DiffLineSeparatorRenderer
//   apply change        DiffUtil.applyModification

import { baseEditorOptions, editorBackground, isDarkTheme, languageFor, monaco } from './monacoSetup.ts';
import { compareTexts, DiffTooBigError } from '../../engine/index.ts';
import type { LineFragment } from '../../engine/index.ts';
import { DARK, LIGHT, MIDDLE_COLOR_FACTOR, cssToHex, cssVar, mix } from './colors.ts';
import type { DiffType, Palette } from './colors.ts';
import { buildFoldGroups, visibleFolds } from './folds.ts';
import type { FoldGroup, FoldRegion } from './folds.ts';
import { FoldedEditor } from './foldedEditor.ts';
import type { DiffLoadMessage, DiffSettings, EditorOptions } from '../../protocol.ts';

export interface ViewerStatus {
  differences: number;
  identical: boolean;
  tooBig: boolean;
  highlightingOff: boolean;
  /** Nothing was compared: only one side exists, or the content is binary. */
  notCompared?: boolean;
}

export interface ViewerHost {
  onEdit(text: string): void;
  onStatus(status: ViewerStatus): void;
}

export interface Change {
  l1: number; l2: number; r1: number; r2: number;
  type: DiffType;
  fragment: LineFragment;
}

interface HitRect { x: number; y: number; w: number; h: number; change: Change }

/** Registry diff.divider.width */
const DIVIDER_WIDTH = 24;
const ICON_SIZE = 14;
const LEFT_SCROLLBAR_WIDTH = 12;
const LEFT = 0;
const RIGHT = 1;

export function diffType(left: boolean, right: boolean): DiffType {
  return left && right ? 'modified' : left ? 'deleted' : 'inserted';
}

export function toChanges(fragments: LineFragment[]): Change[] {
  return fragments.map(f => ({
    l1: f.startLine1, l2: f.endLine1, r1: f.startLine2, r2: f.endLine2,
    type: diffType(f.startLine1 !== f.endLine1, f.startLine2 !== f.endLine2),
    fragment: f,
  }));
}

export function currentPalette(): Palette {
  return isDarkTheme() ? DARK : LIGHT;
}

/** Publishes the diff colors as CSS variables; the pale variants depend on the editor background. */
export function applyPaletteCss(): void {
  const p = currentPalette();
  const bg = editorBackground();
  const root = document.documentElement.style;
  for (const t of ['modified', 'inserted', 'deleted'] as DiffType[]) {
    root.setProperty(`--idea-${t}`, p.color[t]);
    root.setProperty(`--idea-${t}-pale`, mix(p.color[t], bg, MIDDLE_COLOR_FACTOR));
  }
  // DiffLineSeparatorRenderer.createImage: a wave with a quarter-period of `step` and half-height 3.
  const step = Math.max(Math.floor(DIVIDER_WIDTH / 6), 2);
  const h = 3;
  const gap = 1;
  const dx = step / 2;
  const upper = gap, center = h + gap, lower = h * 2 + gap;
  const path = `M0 ${upper} Q${step - dx} ${upper} ${step} ${center} Q${step * 2 - dx} ${lower} ${step * 2} ${lower} Q${step * 3 - dx} ${lower} ${step * 3} ${center} Q${step * 4 - dx} ${upper} ${step * 4} ${upper}`;
  const svg = (width: number) => `url("data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='${step * 4}' height='${h * 2 + gap * 2}'><path d='${path}' fill='none' stroke='${p.wave}' stroke-width='${width}'/></svg>`)}")`;
  root.setProperty('--jl-wave', svg(1));
  root.setProperty('--jl-wave-hover', svg(2));
}

export class SideBySideViewer {
  readonly root: HTMLDivElement;
  private readonly titleEls: HTMLDivElement[] = [];
  private readonly titleGap: HTMLDivElement;
  private readonly paneEls: HTMLDivElement[] = [];
  private readonly canvas: HTMLCanvasElement;
  private readonly banner: HTMLDivElement;
  private readonly leftScroll: HTMLDivElement;
  private readonly leftThumb: HTMLDivElement;
  private readonly fe: FoldedEditor[] = [];
  private readonly decorations: monaco.editor.IEditorDecorationsCollection[] = [];
  private models: monaco.editor.ITextModel[] = [];
  private modelListener: monaco.IDisposable | undefined;

  private changes: Change[] = [];
  private groups: FoldGroup[] = [];
  private expanded = new Map<string, number>();
  private settings: DiffSettings;
  private editable = false;
  private localChanges = false;
  private oneSide: 'left' | 'right' | undefined;
  private syncing = false;
  private currentSide = RIGHT;
  private suppressEdit = false;
  private rediffTimer: number | undefined;
  private editTimer: number | undefined;
  private lastDiffMs = 0;
  private drawRequested = false;
  private hits: HitRect[] = [];
  private layout = { lnL: 30, icon: 0, lnR: 30, charW: 8, total: 84 };
  private disposed = false;

  constructor(parent: HTMLElement, private readonly host: ViewerHost, private editorOptions: EditorOptions, settings: DiffSettings) {
    this.settings = settings;
    this.root = document.createElement('div');
    this.root.className = 'sbs';
    this.root.innerHTML = `
      <div class="titles"><div class="title"></div><div class="title-gap"></div><div class="title"></div></div>
      <div class="banner"></div>
      <div class="panes"><div class="pane"></div><canvas class="center"></canvas><div class="pane"></div></div>`;
    parent.appendChild(this.root);
    const titles = this.root.querySelectorAll<HTMLDivElement>('.title');
    this.titleEls = [titles[0], titles[1]];
    this.titleGap = this.root.querySelector('.title-gap')!;
    const panes = this.root.querySelectorAll<HTMLDivElement>('.pane');
    this.paneEls = [panes[0], panes[1]];
    this.canvas = this.root.querySelector('canvas')!;
    this.banner = this.root.querySelector('.banner')!;

    const base = baseEditorOptions(editorOptions);
    // The left editor is "mirrored" in IntelliJ (EditorEx.VERTICAL_SCROLLBAR_LEFT): its gutter sits next to the
    // divider and its scrollbar is on the left edge. Monaco cannot move its scrollbar, so it is hidden and replaced.
    const leftEditor = monaco.editor.create(this.paneEls[LEFT], {
      ...base, readOnly: true, overviewRulerLanes: 0, lineDecorationsWidth: 6 + LEFT_SCROLLBAR_WIDTH,
      scrollbar: { ...base.scrollbar, vertical: 'hidden', verticalScrollbarSize: 0 },
    });
    this.leftScroll = document.createElement('div');
    this.leftScroll.className = 'left-scrollbar';
    this.leftThumb = document.createElement('div');
    this.leftThumb.className = 'thumb';
    this.leftScroll.appendChild(this.leftThumb);
    this.paneEls[LEFT].appendChild(this.leftScroll);
    this.installLeftScrollbar();
    const rightEditor = monaco.editor.create(this.paneEls[RIGHT], { ...base, readOnly: true, overviewRulerLanes: 1 });
    this.fe = [
      new FoldedEditor(leftEditor, r => this.expandFold(r)),
      new FoldedEditor(rightEditor, r => this.expandFold(r)),
    ];
    this.decorations = [leftEditor.createDecorationsCollection(), rightEditor.createDecorationsCollection()];

    for (const side of [LEFT, RIGHT]) {
      const editor = this.fe[side].editor;
      editor.onDidScrollChange(e => this.onScroll(side, e));
      editor.onDidFocusEditorText(() => { this.currentSide = side; });
      editor.onDidLayoutChange(() => this.requestDraw());
    }

    this.canvas.addEventListener('mousedown', e => this.onCanvasMouse(e, true));
    this.canvas.addEventListener('mousemove', e => this.onCanvasMouse(e, false));
    this.canvas.addEventListener('wheel', e => {
      // Scrolling over the divider scrolls the diff.
      const fe = this.fe[this.currentSide];
      fe.editor.setScrollTop(fe.scrollTop + e.deltaY);
      e.preventDefault();
    }, { passive: false });
    new ResizeObserver(() => this.requestDraw()).observe(this.root);
  }

  dispose(): void {
    this.disposed = true;
    this.modelListener?.dispose();
    for (const fe of this.fe) fe.editor.dispose();
    for (const m of this.models) m.dispose();
    this.root.remove();
  }

  focus(): void {
    this.fe[this.oneSide === 'left' ? LEFT : this.currentSide].editor.focus();
  }

  setVisible(visible: boolean): void {
    this.root.style.display = visible ? '' : 'none';
    if (visible) this.requestDraw();
  }

  // ---------------------------------------------------------------- scrollbar of the left pane

  private leftScrollMetrics(): { view: number; max: number; thumb: number; track: number } {
    const fe = this.fe[LEFT];
    const view = fe.viewHeight;
    const total = fe.editor.getScrollHeight();
    const max = Math.max(0, total - view);
    const thumb = max === 0 ? 0 : Math.max(20, Math.floor(view * view / total));
    return { view, max, thumb, track: view - thumb };
  }

  private updateLeftScrollbar(): void {
    const m = this.leftScrollMetrics();
    this.leftScroll.style.display = m.max === 0 ? 'none' : '';
    if (m.max === 0) return;
    this.leftThumb.style.height = m.thumb + 'px';
    this.leftThumb.style.top = Math.round(this.fe[LEFT].scrollTop / m.max * m.track) + 'px';
  }

  private installLeftScrollbar(): void {
    const editor = () => this.fe[LEFT].editor;
    this.leftThumb.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();
      const startY = e.clientY;
      const startTop = this.fe[LEFT].scrollTop;
      this.leftScroll.classList.add('dragging');
      const move = (ev: MouseEvent) => {
        const m = this.leftScrollMetrics();
        if (m.track > 0) editor().setScrollTop(startTop + (ev.clientY - startY) * m.max / m.track);
      };
      const up = () => {
        this.leftScroll.classList.remove('dragging');
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
    // A click on the track pages towards the pointer.
    this.leftScroll.addEventListener('mousedown', e => {
      if (e.target !== this.leftScroll) return;
      e.preventDefault();
      const thumbTop = this.leftThumb.getBoundingClientRect().top;
      const page = this.fe[LEFT].viewHeight;
      editor().setScrollTop(this.fe[LEFT].scrollTop + (e.clientY < thumbTop ? -page : page));
    });
  }

  // ---------------------------------------------------------------- content

  setContent(msg: DiffLoadMessage, scrollTo: 'first' | 'last' = 'first'): void {
    this.editable = msg.editable;
    this.localChanges = msg.localChanges;
    this.editorOptions = msg.editor;
    this.settings = msg.settings;
    this.expanded.clear();
    this.currentSide = RIGHT;

    const binary = msg.left.binary || msg.right.binary;
    this.oneSide = binary ? undefined : msg.left.text === null && msg.right.text !== null ? 'right'
      : msg.right.text === null && msg.left.text !== null ? 'left' : undefined;
    this.root.classList.toggle('one-left', this.oneSide === 'left');
    this.root.classList.toggle('one-right', this.oneSide === 'right');
    this.root.classList.toggle('binary', !!binary);
    this.banner.dataset.binary = binary ? '1' : '';

    this.titleEls[LEFT].textContent = msg.left.title;
    this.titleEls[RIGHT].textContent = msg.right.title;

    const language = languageFor(msg.path);
    const old = this.models;
    this.modelListener?.dispose();
    this.models = [msg.left.text ?? '', msg.right.text ?? ''].map(text => {
      const model = monaco.editor.createModel(text, language);
      model.setEOL(monaco.editor.EndOfLineSequence.LF);
      model.updateOptions({ tabSize: msg.editor.tabSize });
      return model;
    });
    for (const side of [LEFT, RIGHT]) {
      const editor = this.fe[side].editor;
      editor.setModel(this.models[side]);
      editor.updateOptions({
        fontFamily: msg.editor.fontFamily, fontSize: msg.editor.fontSize, lineHeight: msg.editor.lineHeight, fontLigatures: msg.editor.fontLigatures,
        // A lone side is an ordinary editor (SimpleOnesideDiffViewer): give it its own line numbers.
        lineNumbers: this.oneSide ? 'on' : 'off', lineNumbersMinChars: this.oneSide ? 4 : 0,
      });
    }
    this.fe[RIGHT].editor.updateOptions({ readOnly: !this.editable });
    for (const m of old) m.dispose();

    this.modelListener = this.models[RIGHT].onDidChangeContent(() => this.onRightEdited());

    this.rediff();
    this.syncing = true;
    for (const fe of this.fe) { fe.editor.setScrollTop(0); fe.editor.setScrollLeft(0); }
    this.syncing = false;
    // Wait for Monaco to lay the new models out before scrolling to the first change.
    requestAnimationFrame(() => {
      if (this.disposed) return;
      const target = scrollTo === 'last' ? this.changes[this.changes.length - 1] : this.changes[0];
      if (target && !this.oneSide) this.scrollToChange(target);
      this.requestDraw();
    });
  }

  updateSide(side: 'left' | 'right', text: string | null): void {
    const idx = side === 'left' ? LEFT : RIGHT;
    const model = this.models[idx];
    if (!model || text === null || model.getValue() === text) return;
    this.suppressEdit = true;
    try {
      // Replace through an edit so that the scroll position and the undo stack survive.
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
    } finally {
      this.suppressEdit = false;
    }
    this.rediff();
  }

  applySettings(settings: DiffSettings): void {
    const foldingChanged = settings.collapse !== this.settings.collapse || settings.contextRange !== this.settings.contextRange;
    this.settings = settings;
    if (foldingChanged) this.expanded.clear();
    this.rediff();
    if (settings.syncScroll && !this.oneSide) this.syncFrom(this.currentSide);
  }

  setEditorOptions(o: EditorOptions): void {
    this.editorOptions = o;
    for (const fe of this.fe) fe.editor.updateOptions({ fontFamily: o.fontFamily, fontSize: o.fontSize, lineHeight: o.lineHeight, fontLigatures: o.fontLigatures });
    this.updateFolds();
    this.requestDraw();
  }

  themeChanged(): void {
    this.updateDecorations();
    this.requestDraw();
  }

  private onRightEdited(): void {
    if (this.suppressEdit) return;
    if (this.editTimer) clearTimeout(this.editTimer);
    this.editTimer = window.setTimeout(() => this.host.onEdit(this.models[RIGHT].getValue()), 300);
    // Re-compare right away while it is cheap, otherwise shortly after the user stops typing.
    if (this.lastDiffMs < 25) this.rediff();
    else {
      if (this.rediffTimer) clearTimeout(this.rediffTimer);
      this.rediffTimer = window.setTimeout(() => this.rediff(), 300);
    }
  }

  // ---------------------------------------------------------------- compare

  private rediff(): void {
    if (this.models.length < 2) return;
    const started = performance.now();
    let fragments: LineFragment[] = [];
    let tooBig = false;
    const text1 = this.models[LEFT].getValue();
    const text2 = this.models[RIGHT].getValue();
    const off = this.settings.highlight === 'DO_NOT_HIGHLIGHT';
    if (!off && !this.oneSide && this.banner.dataset.binary !== '1') {
      try {
        fragments = compareTexts(text1, text2, this.settings.ignore, this.settings.highlight as Exclude<DiffSettings['highlight'], 'DO_NOT_HIGHLIGHT'>);
      } catch (e) {
        if (e instanceof DiffTooBigError) tooBig = true;
        else throw e;
      }
    }
    this.lastDiffMs = performance.now() - started;
    this.changes = toChanges(fragments);
    for (const fe of this.fe) fe.refreshVisual();
    this.updateDecorations();
    this.updateFolds();
    this.computeLayout();
    this.requestDraw();

    const identical = !this.oneSide && text1 === text2;
    this.banner.textContent = this.banner.dataset.binary === '1' ? 'Cannot show diff: binary file'
      : tooBig ? 'Cannot calculate differences: the files are too different'
      : identical ? 'Contents are identical'
      : off ? 'Differences highlighting is off' : '';
    this.banner.style.display = this.banner.textContent ? 'block' : 'none';
    this.host.onStatus({ differences: this.changes.length, identical, tooBig, highlightingOff: off, notCompared: !!this.oneSide || this.banner.dataset.binary === '1' });
  }

  get differenceCount(): number {
    return this.changes.length;
  }

  // ---------------------------------------------------------------- highlighting

  private updateDecorations(): void {
    const palette = currentPalette();
    const out: monaco.editor.IModelDeltaDecoration[][] = [[], []];
    const lineCounts = this.models.map(m => m.getLineCount());

    this.changes.forEach((c, index) => {
      const ranges = [[c.l1, c.l2], [c.r1, c.r2]];
      const ignored = c.fragment.innerFragments !== null; // paler background when inner fragments are highlighted
      const prev = index > 0 ? this.changes[index - 1] : undefined;
      for (const side of [LEFT, RIGHT]) {
        const [start, end] = ranges[side];
        const count = lineCounts[side];
        const ruler = side === RIGHT ? { color: palette.stripe[c.type], position: monaco.editor.OverviewRulerLane.Full } : undefined;
        if (start !== end) {
          out[side].push({
            range: new monaco.Range(start + 1, 1, end, 1),
            options: { isWholeLine: true, className: `jl-line idea-${c.type}${ignored ? '-pale' : ''}`, overviewRuler: ruler },
          });
          // createNonSquashedChangesSeparator: a line between two directly adjoining changes
          if (prev) {
            const [ps, pe] = side === LEFT ? [prev.l1, prev.l2] : [prev.r1, prev.r2];
            if (ps !== pe && pe === start) {
              out[side].push({ range: new monaco.Range(start + 1, 1, start + 1, 1), options: { isWholeLine: true, className: 'jl-edge jl-edge-top1 jl-edge-modified' } });
            }
          }
        } else {
          // Empty range: a 2px line between the lines (or at the very top / bottom of the document).
          const cls = `jl-edge jl-edge-${c.type}`;
          const add = (line: number, pos: string) => out[side].push({
            range: new monaco.Range(line, 1, line, 1), options: { isWholeLine: true, className: `${cls} jl-edge-${pos}`, overviewRuler: ruler },
          });
          if (start === 0) add(1, 'top2');
          else if (start >= count) add(count, 'bottom2');
          else { add(start, 'bottom1'); add(start + 1, 'top1'); }
        }
      }

      for (const inner of c.fragment.innerFragments ?? []) {
        const t = diffType(inner.endOffset1 !== inner.startOffset1, inner.endOffset2 !== inner.startOffset2);
        const spans = [
          [c.fragment.startOffset1 + inner.startOffset1, c.fragment.startOffset1 + inner.endOffset1],
          [c.fragment.startOffset2 + inner.startOffset2, c.fragment.startOffset2 + inner.endOffset2],
        ];
        for (const side of [LEFT, RIGHT]) {
          const model = this.models[side];
          const a = model.getPositionAt(spans[side][0]);
          const b = model.getPositionAt(spans[side][1]);
          if (spans[side][0] === spans[side][1]) {
            // DiffEmptyHighlighterRenderer: a 2px vertical mark where the other side has extra text
            out[side].push({ range: new monaco.Range(a.lineNumber, a.column, a.lineNumber, a.column), options: { beforeContentClassName: `jl-empty jl-empty-${t}` } });
          } else {
            out[side].push({ range: new monaco.Range(a.lineNumber, a.column, b.lineNumber, b.column), options: { inlineClassName: `jl-w-${t}` } });
          }
        }
      }
    });
    this.decorations[LEFT].set(out[LEFT]);
    this.decorations[RIGHT].set(out[RIGHT]);
  }

  // ---------------------------------------------------------------- folding

  private updateFolds(): void {
    const lineCounts = this.models.map(m => m.getLineCount());
    this.groups = this.settings.collapse && !this.oneSide
      ? buildFoldGroups(this.changes.map(c => [c.l1, c.l2, c.r1, c.r2]), lineCounts, this.settings.contextRange)
      : [];
    this.syncing = true;
    try {
      this.fe[LEFT].setFolds(visibleFolds(this.groups, this.expanded, LEFT));
      this.fe[RIGHT].setFolds(visibleFolds(this.groups, this.expanded, RIGHT));
    } finally {
      this.syncing = false;
    }
  }

  private expandFold(region: FoldRegion): void {
    const key = region.group.key;
    this.expanded.set(key, (this.expanded.get(key) ?? 0) + 1);
    this.updateFolds();
    if (this.settings.syncScroll) this.syncFrom(this.currentSide);
    this.requestDraw();
  }

  // ---------------------------------------------------------------- synchronized scrolling

  private onScroll(side: number, e: monaco.IScrollEvent): void {
    if (!this.syncing && this.settings.syncScroll && !this.oneSide) {
      this.syncing = true;
      try {
        if (e.scrollLeftChanged) this.fe[1 - side].editor.setScrollLeft(this.fe[side].editor.getScrollLeft());
        if (e.scrollTopChanged) this.syncVertical(side);
      } finally {
        this.syncing = false;
      }
    }
    this.requestDraw();
  }

  private syncFrom(side: number): void {
    if (this.syncing) return;
    this.syncing = true;
    try {
      this.syncVertical(side);
    } finally {
      this.syncing = false;
    }
    this.requestDraw();
  }

  /** BaseSyncScrollable.getRange over the pairs (0,0), (start,start), (end,end) ..., (lineCount1, lineCount2). */
  private getRange(masterSide: number, line: number): { start1: number; end1: number; start2: number; end2: number } {
    if (this.changes.length === 0) return { start1: line, end1: line + 1, start2: line, end2: line + 1 };
    let left1 = 0, left2 = 0, right1 = 0, right2 = 0;
    const process = (l: number, r: number): boolean => {
      left1 = left2; right1 = right2;
      left2 = l; right2 = r;
      return line > (masterSide === LEFT ? l : r);
    };
    scan: {
      if (!process(0, 0)) break scan;
      for (const c of this.changes) {
        if (!process(c.l1, c.r1)) break scan;
        if (!process(c.l2, c.r2)) break scan;
      }
      process(this.fe[LEFT].lineCount, this.fe[RIGHT].lineCount);
    }
    return masterSide === LEFT
      ? { start1: left1, end1: left2, start2: right1, end2: right2 }
      : { start1: right1, end1: right2, start2: left1, end2: left2 };
  }

  /** BaseSyncScrollable.transferLine */
  private static transferLine(line: number, r: { start1: number; end1: number; start2: number; end2: number }): number {
    if (r.start1 === line) return r.start2;
    if (r.end1 === line) return r.end2;
    if (r.end1 < line) return (line - r.end1) + r.end2;
    return Math.min(r.start2 + (line - r.start1), r.end2);
  }

  /** ScrollHelper.transferVisualLine */
  private transferVisualLine(masterSide: number, masterVisualLine: number): number {
    const master = this.fe[masterSide];
    const slave = this.fe[1 - masterSide];
    const masterLine = master.visual.toLogical(masterVisualLine);
    const range = this.getRange(masterSide, masterLine);
    const masterStart = master.visual.toVisual(range.start1);
    const masterEnd = range.start1 === range.end1 ? masterStart : master.visual.toVisual(range.end1);
    const slaveStart = slave.visual.toVisual(range.start2);
    const slaveEnd = range.start2 === range.end2 ? slaveStart : slave.visual.toVisual(range.end2);
    return SideBySideViewer.transferLine(masterVisualLine, { start1: masterStart, end1: masterEnd, start2: slaveStart, end2: slaveEnd });
  }

  /** ScrollHelper.syncVerticalScroll (without an animation anchor). */
  private syncVertical(masterSide: number): void {
    const master = this.fe[masterSide];
    const slave = this.fe[1 - masterSide];
    if (master.editor.getModel()?.getValueLength() === 0) return;

    const lineHeight = master.lineHeight;
    const viewY = Math.round(master.scrollTop);
    const middleY = Math.floor(master.viewHeight / 3);
    const masterOffset = viewY + middleY;

    const masterVisualLine = master.yToVisualLine(masterOffset);
    const convertedVisualLine = this.transferVisualLine(masterSide, masterVisualLine);

    const slaveOffset = slave.visualLineToY(convertedVisualLine);
    const masterOffsetRaw = master.visualLineToY(masterVisualLine);
    // ensure that anchor lines are in the same phase
    const correction = (masterOffset - masterOffsetRaw) % lineHeight;
    const offset = slaveOffset - middleY + correction;

    const half = Math.floor(lineHeight / 2);
    const onlyMajorBackward = correction < half && masterVisualLine > 0 &&
      convertedVisualLine === this.transferVisualLine(masterSide, masterVisualLine - 1);
    const onlyMajorForward = correction > half &&
      convertedVisualLine === this.transferVisualLine(masterSide, masterVisualLine + 1);

    const current = Math.round(slave.scrollTop);
    if ((onlyMajorForward && offset > current) || (onlyMajorBackward && offset < current)) {
      if (Math.abs(offset - current) < lineHeight) return;
    }
    slave.editor.setScrollTop(offset);
  }

  /** SyncScrollSupport.getTargetOffsets: where both editors must scroll to show a change at 1/3 of the height. */
  private getTargetOffsets(startLines: number[], endLines: number[]): number[] {
    const count = 2;
    const topOffsets: number[] = [], rangeHeights: number[] = [], gapLines: number[] = [];
    const editorHeights: number[] = [], maximumOffsets: number[] = [], topShifts: number[] = [];
    for (let i = 0; i < count; i++) {
      const fe = this.fe[i];
      const lh = fe.lineHeight;
      topOffsets[i] = fe.visual.toVisual(startLines[i]) * lh;
      const bottom = fe.visual.toVisual(endLines[i] + 1) * lh;
      rangeHeights[i] = bottom - topOffsets[i];
      gapLines[i] = 2 * lh;
      editorHeights[i] = fe.viewHeight;
      maximumOffsets[i] = fe.maxScrollTop;
      const canShow = 2 * gapLines[i] + rangeHeights[i] <= editorHeights[i];
      const shift = Math.floor(editorHeights[i] / 3);
      topShifts[i] = canShow ? Math.min(editorHeights[i] - gapLines[i] - rangeHeights[i], shift) : gapLines[i];
    }
    let topShift = Math.min(...topShifts);
    topShift = Math.min(topShift, Math.min(...topOffsets)); // at the top of the file

    const offsets: number[] = [];
    let haveEnoughSpace = true;
    for (let i = 0; i < count; i++) {
      offsets[i] = topOffsets[i] - topShift;
      haveEnoughSpace = haveEnoughSpace && maximumOffsets[i] > offsets[i];
    }
    if (haveEnoughSpace) return offsets;

    // One of the ranges is at the end of the file - we can't scroll where we want to.
    topShift = 0;
    for (let i = 0; i < count; i++) topShift = Math.max(topOffsets[i] - maximumOffsets[i], topShift);
    for (let i = 0; i < count; i++) {
      offsets[i] = topOffsets[i] - topShift + Math.max(topShift + rangeHeights[i] + gapLines[i] - editorHeights[i], 0);
      offsets[i] = Math.min(offsets[i], topOffsets[i] - gapLines[i]);
    }
    return offsets;
  }

  private moveCaret(side: number, line: number): void {
    const fe = this.fe[side];
    const lineNumber = Math.max(1, Math.min(line + 1, fe.lineCount));
    fe.editor.setSelection(new monaco.Selection(lineNumber, 1, lineNumber, 1));
  }

  private scrollToChange(c: Change): void {
    this.moveCaret(LEFT, c.l1);
    this.moveCaret(RIGHT, c.r1);
    const offsets = this.getTargetOffsets([c.l1, c.r1], [c.l2, c.r2]);
    this.syncing = true;
    try {
      for (const side of [LEFT, RIGHT]) {
        this.fe[side].editor.setScrollLeft(0);
        this.fe[side].editor.setScrollTop(Math.max(0, offsets[side]));
      }
    } finally {
      this.syncing = false;
    }
    this.requestDraw();
  }

  // ---------------------------------------------------------------- navigation (PrevNextDifferenceIterableBase)

  private caretLine(): number {
    return (this.fe[this.currentSide].editor.getPosition()?.lineNumber ?? 1) - 1;
  }

  private start(c: Change): number {
    return this.currentSide === LEFT ? c.l1 : c.r1;
  }

  private end(c: Change): number {
    return this.currentSide === LEFT ? c.l2 : c.r2;
  }

  goNext(): boolean {
    const changes = this.changes;
    if (changes.length === 0 || this.oneSide) return false;
    const line = this.caretLine();
    if (line === this.fe[this.currentSide].lineCount - 1) return false;
    if (this.start(changes[changes.length - 1]) <= line) return false;
    const next = changes.find(c => this.start(c) > line);
    if (!next) return false;
    this.scrollToChange(next);
    return true;
  }

  goPrev(): boolean {
    const changes = this.changes;
    if (changes.length === 0 || this.oneSide) return false;
    const line = this.caretLine();
    if (line === 0) return false;
    const first = changes[0];
    if (this.end(first) > line) return false;
    if (this.start(first) >= line) return false;
    for (let i = 0; i < changes.length; i++) {
      const next = i < changes.length - 1 ? changes[i + 1] : undefined;
      if (!next || this.end(next) > line || this.start(next) >= line) {
        this.scrollToChange(changes[i]);
        return true;
      }
    }
    return false;
  }

  caretPosition(): { line: number; column: number } {
    const side = this.oneSide === 'left' ? LEFT : RIGHT;
    const p = this.fe[side].editor.getPosition();
    return { line: (p?.lineNumber ?? 1) - 1, column: (p?.column ?? 1) - 1 };
  }

  // ---------------------------------------------------------------- applying a change (Revert / Accept)

  /** Ctrl+Alt+R: replace the right side of the changes under the caret / selection with the left side. */
  applyLeftAtCaret(): void {
    if (!this.editable) return;
    const sel = this.fe[this.currentSide].editor.getSelection();
    if (!sel) return;
    const from = sel.startLineNumber - 1;
    const to = sel.endLineNumber - 1;
    const selected = this.changes.filter(c => {
      const s = this.start(c), e = this.end(c);
      return s === e ? (s >= from && s <= to + 1) : (s <= to && e > from);
    });
    // Bottom-up, so that earlier line numbers stay valid.
    for (const c of selected.reverse()) this.replaceChange(c);
  }

  /** SimpleDiffViewer.replaceChange(change, Side.LEFT) -> DiffUtil.applyModification */
  private replaceChange(c: Change): void {
    if (!this.editable) return;
    const src = this.models[LEFT];
    const dst = this.models[RIGHT];
    const editor = this.fe[RIGHT].editor;
    if (c.r1 === c.r2 && c.l1 === c.l2) return;

    const lineStart = (m: monaco.editor.ITextModel, line: number) => m.getOffsetAt({ lineNumber: line + 1, column: 1 });
    const lineEnd = (m: monaco.editor.ITextModel, line: number) => m.getOffsetAt({ lineNumber: line + 1, column: m.getLineMaxColumn(line + 1) });
    // DiffRangeUtil.getLinesRange: '\n' is a separator between lines, not a part of a line.
    const linesRange = (m: monaco.editor.ITextModel, line1: number, line2: number): [number, number] => {
      if (line1 === line2) {
        const o = line1 < m.getLineCount() ? lineStart(m, line1) : m.getValueLength();
        return [o, o];
      }
      return [lineStart(m, line1), lineEnd(m, line2 - 1)];
    };
    const [so1, so2] = linesRange(src, c.l1, c.l2);
    const text = src.getValue().substring(so1, so2);

    let offset1: number, offset2: number, insert: string;
    if (c.r1 === c.r2) {
      // insertLines
      if (c.r1 === dst.getLineCount()) { offset1 = offset2 = dst.getValueLength(); insert = '\n' + text; }
      else { offset1 = offset2 = lineStart(dst, c.r1); insert = text + '\n'; }
    } else if (c.l1 === c.l2) {
      // deleteLines
      [offset1, offset2] = linesRange(dst, c.r1, c.r2);
      if (offset1 > 0) offset1--;
      else if (offset2 < dst.getValueLength()) offset2++;
      insert = '';
    } else {
      // replaceLines
      [offset1, offset2] = linesRange(dst, c.r1, c.r2);
      insert = text;
    }
    const a = dst.getPositionAt(offset1);
    const b = dst.getPositionAt(offset2);
    editor.pushUndoStop();
    editor.executeEdits('jl-diff', [{ range: new monaco.Range(a.lineNumber, a.column, b.lineNumber, b.column), text: insert, forceMoveMarkers: true }]);
    editor.pushUndoStop();
  }

  // ---------------------------------------------------------------- gutter + divider painting

  private computeLayout(): void {
    const ctx = this.canvas.getContext('2d')!;
    ctx.font = `${this.editorOptions.fontSize}px ${this.editorOptions.fontFamily}`;
    const charW = ctx.measureText('0').width || 8;
    const digits = (n: number) => Math.max(2, String(n).length);
    const lnL = Math.ceil(digits(this.models[LEFT]?.getLineCount() ?? 1) * charW) + 12;
    const lnR = Math.ceil(digits(this.models[RIGHT]?.getLineCount() ?? 1) * charW) + 12;
    const icon = this.editable ? ICON_SIZE + 4 : 0;
    const total = lnL + icon + DIVIDER_WIDTH + lnR;
    this.layout = { lnL, icon, lnR, charW, total };
    const px = `${total}px`;
    if (this.canvas.style.width !== px) {
      this.canvas.style.width = px;
      this.titleGap.style.width = px;
    }
  }

  requestDraw(): void {
    if (this.drawRequested || this.disposed) return;
    this.drawRequested = true;
    requestAnimationFrame(() => {
      this.drawRequested = false;
      if (!this.disposed) this.draw();
    });
  }

  /** DiffDrawUtil.getGutterMarkerPaintRange, in viewport coordinates. */
  private markerRange(side: number, start: number, end: number): [number, number] {
    const fe = this.fe[side];
    const scroll = Math.round(fe.scrollTop);
    if (start === end) {
      const y = start === 0 ? fe.lineToY(0, true) + 1 : fe.lineToY(start - 1, false);
      return [y - scroll, y - scroll];
    }
    return [fe.lineToY(start, true) - scroll, fe.lineToY(end - 1, false) - scroll];
  }

  private draw(): void {
    const canvas = this.canvas;
    if (this.root.style.display === 'none') return;
    this.updateLeftScrollbar();
    if (this.oneSide) return;
    const width = this.layout.total;
    const height = canvas.clientHeight;
    if (height === 0) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    const g = canvas.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const palette = currentPalette();
    const bg = editorBackground();
    // DiffDrawUtil.getDividerColor: the divider has the gutter background
    g.fillStyle = bg;
    g.fillRect(0, 0, width, height);

    const { lnL, icon, lnR } = this.layout;
    const xDivider = lnL + icon;
    const xRightGutter = xDivider + DIVIDER_WIDTH;
    const lh = this.fe[LEFT].lineHeight;

    // DiffLineMarkerRenderer.drawMarker
    const gutterMarker = (x1: number, x2: number, y1: number, y2: number, color: string) => {
      g.fillStyle = color;
      if (y2 - y1 > 2) g.fillRect(x1, y1, x2 - x1, y2 - y1);
      else g.fillRect(x1, y1 - 1, x2 - x1, 2); // empty range: a 2px line
    };

    // Curve between the panes, control points at 30% / 70% of the width (CTRL_PROXIMITY_X = 0.3)
    const curve = (x1: number, x2: number, y1: number, y2: number, forward: boolean, move: boolean) => {
      const w = x2 - x1;
      if (forward) {
        if (move) g.moveTo(x1, y1);
        g.bezierCurveTo(x1 + w * 0.3, y1, x1 + w * 0.7, y2, x2, y2);
      } else {
        if (move) g.moveTo(x2, y2); else g.lineTo(x2, y2);
        g.bezierCurveTo(x1 + w * 0.7, y2, x1 + w * 0.3, y1, x1, y1);
      }
    };

    this.hits = [];
    for (const c of this.changes) {
      const [ly1, ly2] = this.markerRange(LEFT, c.l1, c.l2);
      const [ry1, ry2] = this.markerRange(RIGHT, c.r1, c.r2);
      if ((ly2 < -lh && ry2 < -lh) || (ly1 > height + lh && ry1 > height + lh)) continue;
      const color = palette.color[c.type];

      gutterMarker(0, xDivider, ly1, ly2, color);
      gutterMarker(xRightGutter, width, ry1, ry2, color);

      // DividerPolygon.paint
      let startY1: number, endY1: number, startY2: number, endY2: number;
      if (ly2 - ly1 < 2) { startY1 = ly1 - 1; endY1 = ly1; } else { startY1 = ly1; endY1 = ly2 - 1; }
      if (ry2 - ry1 < 2) { startY2 = ry1 - 1; endY2 = ry1; } else { startY2 = ry1; endY2 = ry2 - 1; }
      g.fillStyle = color;
      g.beginPath();
      curve(xDivider, xRightGutter, startY1, startY2, true, true);
      curve(xDivider, xRightGutter, endY1 + 1, endY2 + 1, false, false);
      g.closePath();
      g.fill();
      // 'fill' draws too thin a shape on steep slopes: keep the band at least 1px thick
      g.strokeStyle = color;
      g.lineWidth = 1;
      g.beginPath();
      curve(xDivider, xRightGutter, Math.floor((startY1 + endY1) / 2) + 0.5, Math.floor((startY2 + endY2) / 2) + 0.5, true, true);
      g.stroke();
    }

    this.drawFoldSeparators(g, palette, xDivider, xRightGutter, width);
    this.drawLineNumbers(g, height, lnL, xRightGutter, lnR);

    if (this.editable) {
      // The "»" gutter action of the left editor (Revert for local changes, Accept otherwise)
      const left = this.fe[LEFT];
      const scroll = Math.round(left.scrollTop);
      g.strokeStyle = palette.arrow;
      g.lineWidth = 1;
      g.lineCap = 'round';
      for (const c of this.changes) {
        const line = Math.min(c.l1, left.lineCount - 1);
        const y = left.lineToY(line, true) - scroll + Math.floor((lh - ICON_SIZE) / 2);
        if (y < -ICON_SIZE || y > height) continue;
        const x = lnL + 2;
        // expui/diff/arrowRight@14x14.svg: M7.5 11.5L12 7L7.5 2.5 M2.5 11.5L7 7L2.5 2.5
        g.beginPath();
        g.moveTo(x + 7.5, y + 11.5); g.lineTo(x + 12, y + 7); g.lineTo(x + 7.5, y + 2.5);
        g.moveTo(x + 2.5, y + 11.5); g.lineTo(x + 7, y + 7); g.lineTo(x + 2.5, y + 2.5);
        g.stroke();
        this.hits.push({ x: x - 2, y: y - 2, w: ICON_SIZE + 4, h: ICON_SIZE + 4, change: c });
      }
      g.lineCap = 'butt';
    }
  }

  private drawLineNumbers(g: CanvasRenderingContext2D, height: number, lnL: number, xRightGutter: number, lnR: number): void {
    const color = cssVar('--vscode-editorLineNumber-foreground');
    g.fillStyle = color ? cssToHex(color, editorBackground()) : (isDarkTheme() ? '#4b5059' : '#aeb3c2');
    g.font = `${this.editorOptions.fontSize}px ${this.editorOptions.fontFamily}`;
    g.textBaseline = 'middle';
    for (const side of [LEFT, RIGHT]) {
      const fe = this.fe[side];
      const lh = fe.lineHeight;
      const scroll = Math.round(fe.scrollTop);
      const lastVisual = fe.visual.visualCount - 1;
      const first = Math.max(0, Math.floor(scroll / lh));
      const last = Math.min(lastVisual, Math.floor((scroll + height) / lh));
      for (let v = first; v <= last; v++) {
        if (fe.visual.isFoldLine(v)) continue;
        const text = String(fe.visual.toLogical(v) + 1);
        const y = v * lh - scroll + lh / 2 + 1;
        if (side === LEFT) {
          // mirrored gutter: numbers start at the editor side
          g.textAlign = 'left';
          g.fillText(text, 6, y);
        } else {
          g.textAlign = 'right';
          g.fillText(text, xRightGutter + lnR - 6, y);
        }
      }
    }
  }

  /** DiffLineSeparatorRenderer: the wavy line of a collapsed fragment, continued through gutters and divider. */
  private drawFoldSeparators(g: CanvasRenderingContext2D, palette: Palette, xDivider: number, xRightGutter: number, width: number): void {
    const lh = this.fe[LEFT].lineHeight;
    const step = Math.max(Math.floor(DIVIDER_WIDTH / 6), 2);
    const h = 3;
    const gap = 1;
    const verticalOffset = Math.floor((lh - 2 * h - 2 * gap) / 2);
    const align = verticalOffset + h + gap;
    g.strokeStyle = palette.wave;
    g.lineWidth = 1;

    const leftFolds = this.fe[LEFT].folds;
    const rightFolds = this.fe[RIGHT].folds;
    for (const lf of leftFolds) {
      const rf = rightFolds.find(r => r.group === lf.group);
      if (!rf) continue;
      const y1 = this.fe[LEFT].lineToY(lf.start, true) - Math.round(this.fe[LEFT].scrollTop);
      const y2 = this.fe[RIGHT].lineToY(rf.start, true) - Math.round(this.fe[RIGHT].scrollTop);
      const canvasH = this.canvas.clientHeight;
      if ((y1 < -lh && y2 < -lh) || (y1 > canvasH && y2 > canvasH)) continue;

      // gutters: plain continuation of the wave
      this.strokeWave(g, 0, xDivider, y1 + verticalOffset + gap, step, h);
      this.strokeWave(g, xRightGutter, width, y2 + verticalOffset + gap, step, h);

      // divider: DiffLineSeparatorRenderer.drawConnectorLine
      const x1 = xDivider, x2 = xRightGutter;
      const cy1 = y1 + align, cy2 = y2 + align;
      g.beginPath();
      g.moveTo(x1 - 0.5, cy1);
      const delta = Math.abs(cy2 - cy1) / Math.abs(x2 - x1);
      if (delta < 0.2) {
        const middleX = (x1 + x2) / 2;
        const middleY = (cy1 + cy2) / 2;
        if (x2 - x1 > 5 * step) {
          g.quadraticCurveTo(x1 + step * 0.5, cy1 + h, x1 + step, cy1 + h);
          g.quadraticCurveTo(x1 + step * 1.5, cy1 + h, x1 + step * 2.0, middleY);
          g.quadraticCurveTo(x1 + step * 2.5, middleY - h, middleX, middleY - h);
          g.quadraticCurveTo(x2 - step * 2.5, middleY - h, x2 - step * 2.0, middleY);
          g.quadraticCurveTo(x2 - step * 1.5, cy2 + h, x2 - step * 1.0, cy2 + h);
          g.quadraticCurveTo(x2 - step * 0.5, cy2 + h, x2, cy2);
        } else {
          g.quadraticCurveTo(middleX, middleY + 2 * h, x2, cy2);
        }
      } else if (cy1 > cy2) {
        g.bezierCurveTo(x1 + step * 0.125, cy1 + h * 0.125, x1 + step * 0.125, cy1 + h * 0.5, x1 + step * 0.5, cy1 + h * 0.5);
        g.bezierCurveTo(x2 - step * 2.0, cy1 + h * 0.5, x2 - step * 2.0, cy2 + 2 * h * 2.0, x2, cy2);
      } else {
        g.bezierCurveTo(x1 + step * 2.0, cy1 + 2 * h * 2.0, x1 + step * 2.0, cy2 + h * 0.5, x2 - step * 0.5, cy2 + h * 0.5);
        g.bezierCurveTo(x2 - step * 0.125, cy2 + h * 0.5, x2 - step * 0.125, cy2 + h * 0.125, x2, cy2);
      }
      g.stroke();
    }
  }

  private strokeWave(g: CanvasRenderingContext2D, x1: number, x2: number, upper: number, step: number, h: number): void {
    if (x2 <= x1) return;
    const center = upper + h, lower = upper + 2 * h;
    g.save();
    g.beginPath();
    g.rect(x1, upper - 2, x2 - x1, 2 * h + 4);
    g.clip();
    g.beginPath();
    const period = step * 4;
    for (let x = x2 - Math.ceil((x2 - x1) / period) * period - period; x < x2; x += period) {
      g.moveTo(x, upper);
      g.quadraticCurveTo(x + step / 2, upper, x + step, center);
      g.quadraticCurveTo(x + step * 1.5, lower, x + step * 2, lower);
      g.quadraticCurveTo(x + step * 2.5, lower, x + step * 3, center);
      g.quadraticCurveTo(x + step * 3.5, upper, x + step * 4, upper);
    }
    g.stroke();
    g.restore();
  }

  private onCanvasMouse(e: MouseEvent, click: boolean): void {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hit = this.hits.find(h => x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h);
    this.canvas.style.cursor = hit ? 'pointer' : 'default';
    this.canvas.title = hit ? (this.localChanges ? 'Revert (Ctrl+Alt+R)' : 'Accept (Ctrl+Alt+R)') : '';
    if (click && hit) {
      e.preventDefault();
      this.replaceChange(hit.change);
    }
  }
}
