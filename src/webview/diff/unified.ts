// Unified viewer, following IntelliJ's UnifiedDiffViewer / UnifiedFragmentBuilder:
// unchanged lines come from the right side, each change shows its deleted lines followed by its inserted lines,
// deleted lines use the "deleted" color and inserted lines the "inserted" color
// (DiffDrawUtil.createUnifiedChunkHighlighters).

import { baseEditorOptions, languageFor, monaco } from './monacoSetup.ts';
import { compareTexts, DiffTooBigError } from '../../engine/index.ts';
import type { LineFragment } from '../../engine/index.ts';
import { buildFoldGroups, visibleFolds } from './folds.ts';
import type { FoldGroup, FoldRegion } from './folds.ts';
import { FoldedEditor } from './foldedEditor.ts';
import { currentPalette, toChanges } from './sideBySide.ts';
import type { Change, ViewerHost } from './sideBySide.ts';
import type { DiffLoadMessage, DiffSettings, EditorOptions } from '../../protocol.ts';

interface Block { delStart: number; delEnd: number; insStart: number; insEnd: number; change: Change }

export class UnifiedViewer {
  readonly root: HTMLDivElement;
  private readonly banner: HTMLDivElement;
  private readonly titleEl: HTMLDivElement;
  private readonly fe: FoldedEditor;
  private readonly decorations: monaco.editor.IEditorDecorationsCollection;
  private model: monaco.editor.ITextModel | undefined;
  private texts: [string, string] = ['', ''];
  private blocks: Block[] = [];
  private numbers: [number[], number[]] = [[], []];
  private groups: FoldGroup[] = [];
  private expanded = new Map<string, number>();
  private settings: DiffSettings;
  private path = '';
  private binary = false;
  private disposed = false;

  constructor(parent: HTMLElement, private readonly host: ViewerHost, editorOptions: EditorOptions, settings: DiffSettings) {
    this.settings = settings;
    this.root = document.createElement('div');
    this.root.className = 'unified';
    this.root.innerHTML = '<div class="titles"><div class="title"></div></div><div class="banner"></div><div class="pane"></div>';
    parent.appendChild(this.root);
    this.titleEl = this.root.querySelector('.title')!;
    this.banner = this.root.querySelector('.banner')!;
    const editor = monaco.editor.create(this.root.querySelector<HTMLDivElement>('.pane')!, {
      ...baseEditorOptions(editorOptions), readOnly: true, overviewRulerLanes: 1, lineDecorationsWidth: 10,
      lineNumbers: n => this.lineNumberText(n),
    });
    this.fe = new FoldedEditor(editor, r => this.expandFold(r));
    this.decorations = editor.createDecorationsCollection();
  }

  dispose(): void {
    this.disposed = true;
    this.fe.editor.dispose();
    this.model?.dispose();
    this.root.remove();
  }

  focus(): void {
    this.fe.editor.focus();
  }

  setVisible(visible: boolean): void {
    this.root.style.display = visible ? '' : 'none';
  }

  setContent(msg: DiffLoadMessage, scrollTo: 'first' | 'last' = 'first'): void {
    this.settings = msg.settings;
    this.path = msg.path;
    this.binary = !!(msg.left.binary || msg.right.binary);
    this.texts = [msg.left.text ?? '', msg.right.text ?? ''];
    this.titleEl.textContent = [msg.left.title, msg.right.title].filter(Boolean).join('  →  ');
    this.expanded.clear();
    this.fe.editor.updateOptions({ fontFamily: msg.editor.fontFamily, fontSize: msg.editor.fontSize, lineHeight: msg.editor.lineHeight, fontLigatures: msg.editor.fontLigatures });
    this.rebuild();
    requestAnimationFrame(() => {
      if (this.disposed) return;
      const b = scrollTo === 'last' ? this.blocks[this.blocks.length - 1] : this.blocks[0];
      if (b) this.scrollToBlock(b);
      else this.fe.editor.setScrollTop(0);
    });
  }

  updateSide(side: 'left' | 'right', text: string | null): void {
    if (text === null) return;
    this.texts[side === 'left' ? 0 : 1] = text;
    const top = this.fe.scrollTop;
    this.rebuild();
    this.fe.editor.setScrollTop(top);
  }

  applySettings(settings: DiffSettings): void {
    this.settings = settings;
    this.expanded.clear();
    this.rebuild();
  }

  setEditorOptions(o: EditorOptions): void {
    this.fe.editor.updateOptions({ fontFamily: o.fontFamily, fontSize: o.fontSize, lineHeight: o.lineHeight, fontLigatures: o.fontLigatures });
    this.updateFolds();
  }

  themeChanged(): void {
    this.updateDecorations();
  }

  get differenceCount(): number {
    return this.blocks.length;
  }

  private lineNumberText(lineNumber: number): string {
    const pad = (n: number | undefined, width: number) => (n === undefined || n < 0 ? '' : String(n + 1)).padStart(width, ' ');
    const w1 = String(this.numbers[0].length ? Math.max(...this.numbers[0]) + 1 : 1).length;
    const w2 = String(this.numbers[1].length ? Math.max(...this.numbers[1]) + 1 : 1).length;
    return `${pad(this.numbers[0][lineNumber - 1], w1)}  ${pad(this.numbers[1][lineNumber - 1], w2)}`;
  }

  private rebuild(): void {
    const [text1, text2] = this.texts;
    let fragments: LineFragment[] = [];
    let tooBig = false;
    const off = this.settings.highlight === 'DO_NOT_HIGHLIGHT';
    if (!off && !this.binary) {
      try {
        fragments = compareTexts(text1, text2, this.settings.ignore, this.settings.highlight as Exclude<DiffSettings['highlight'], 'DO_NOT_HIGHLIGHT'>);
      } catch (e) {
        if (e instanceof DiffTooBigError) tooBig = true;
        else throw e;
      }
    }
    const changes = toChanges(fragments);
    const left = text1.split('\n');
    const right = text2.split('\n');

    // UnifiedFragmentBuilder: equal lines from the right side, per change deleted lines then inserted lines
    const lines: string[] = [];
    const n1: number[] = [];
    const n2: number[] = [];
    this.blocks = [];
    let l = 0;
    let r = 0;
    const equal = (untilRight: number) => {
      while (r < untilRight) { lines.push(right[r]); n1.push(l); n2.push(r); l++; r++; }
    };
    for (const c of changes) {
      equal(c.r1);
      l = c.l1;
      const delStart = lines.length;
      for (let i = c.l1; i < c.l2; i++) { lines.push(left[i]); n1.push(i); n2.push(-1); }
      const insStart = lines.length;
      for (let i = c.r1; i < c.r2; i++) { lines.push(right[i]); n1.push(-1); n2.push(i); }
      this.blocks.push({ delStart, delEnd: insStart, insStart, insEnd: lines.length, change: c });
      l = c.l2;
      r = c.r2;
    }
    equal(right.length);
    this.numbers = [n1, n2];

    const old = this.model;
    this.model = monaco.editor.createModel(lines.join('\n'), languageFor(this.path));
    this.model.setEOL(monaco.editor.EndOfLineSequence.LF);
    this.fe.editor.setModel(this.model);
    old?.dispose();
    const w = this.lineNumberText(1).length;
    this.fe.editor.updateOptions({ lineNumbersMinChars: w + 1 });

    this.fe.refreshVisual();
    this.updateDecorations();
    this.updateFolds();

    const identical = text1 === text2;
    this.banner.textContent = this.binary ? 'Cannot show diff: binary file'
      : tooBig ? 'Cannot calculate differences: the files are too different'
      : identical ? 'Contents are identical'
      : off ? 'Differences highlighting is off' : '';
    this.banner.style.display = this.banner.textContent ? 'block' : 'none';
    this.host.onStatus({ differences: this.blocks.length, identical, tooBig, highlightingOff: off });
  }

  private updateDecorations(): void {
    const model = this.model;
    if (!model) return;
    const palette = currentPalette();
    const out: monaco.editor.IModelDeltaDecoration[] = [];
    for (const b of this.blocks) {
      const f = b.change.fragment;
      const ignored = f.innerFragments !== null;
      const line = (start: number, end: number, type: 'deleted' | 'inserted') => {
        if (start === end) return;
        out.push({
          range: new monaco.Range(start + 1, 1, end, 1),
          options: { isWholeLine: true, className: `jl-line idea-${type}${ignored ? '-pale' : ''}`, overviewRuler: { color: palette.stripe[type], position: monaco.editor.OverviewRulerLane.Full } },
        });
      };
      line(b.delStart, b.delEnd, 'deleted');
      line(b.insStart, b.insEnd, 'inserted');

      if (f.innerFragments && b.delStart !== b.delEnd && b.insStart !== b.insEnd) {
        const delBase = model.getOffsetAt({ lineNumber: b.delStart + 1, column: 1 });
        const insBase = model.getOffsetAt({ lineNumber: b.insStart + 1, column: 1 });
        for (const inner of f.innerFragments) {
          const word = (base: number, s: number, e: number, type: 'deleted' | 'inserted') => {
            if (s === e) return;
            const a = model.getPositionAt(base + s);
            const z = model.getPositionAt(base + e);
            out.push({ range: new monaco.Range(a.lineNumber, a.column, z.lineNumber, z.column), options: { inlineClassName: `jl-w-${type}` } });
          };
          word(delBase, inner.startOffset1, inner.endOffset1, 'deleted');
          word(insBase, inner.startOffset2, inner.endOffset2, 'inserted');
        }
      }
    }
    this.decorations.set(out);
  }

  private updateFolds(): void {
    const count = this.model?.getLineCount() ?? 1;
    this.groups = this.settings.collapse ? buildFoldGroups(this.blocks.map(b => [b.delStart, b.insEnd]), [count], this.settings.contextRange) : [];
    this.fe.setFolds(visibleFolds(this.groups, this.expanded, 0));
  }

  private expandFold(region: FoldRegion): void {
    this.expanded.set(region.group.key, (this.expanded.get(region.group.key) ?? 0) + 1);
    this.updateFolds();
  }

  private scrollToBlock(b: Block): void {
    const fe = this.fe;
    const lineNumber = Math.min(b.delStart + 1, fe.lineCount);
    fe.editor.setSelection(new monaco.Selection(lineNumber, 1, lineNumber, 1));
    const top = fe.visual.toVisual(b.delStart) * fe.lineHeight;
    fe.editor.setScrollTop(Math.max(0, top - Math.floor(fe.viewHeight / 3)));
  }

  private caretLine(): number {
    return (this.fe.editor.getPosition()?.lineNumber ?? 1) - 1;
  }

  goNext(): boolean {
    const line = this.caretLine();
    const next = this.blocks.find(b => b.delStart > line);
    if (!next) return false;
    this.scrollToBlock(next);
    return true;
  }

  goPrev(): boolean {
    const line = this.caretLine();
    const before = this.blocks.filter(b => b.insEnd <= line && b.delStart < line);
    const prev = before[before.length - 1];
    if (!prev) return false;
    this.scrollToBlock(prev);
    return true;
  }

  applyLeftAtCaret(): void {
    // The unified viewer is read-only.
  }

  caretPosition(): { line: number; column: number } {
    const p = this.fe.editor.getPosition();
    const idx = (p?.lineNumber ?? 1) - 1;
    let line = this.numbers[1][idx];
    // On a deleted line, jump to the next line that exists in the current file.
    for (let i = idx; (line === undefined || line < 0) && i < this.numbers[1].length; i++) line = this.numbers[1][i];
    return { line: Math.max(0, line ?? 0), column: (p?.column ?? 1) - 1 };
  }
}
