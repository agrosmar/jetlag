import { monaco } from './monacoSetup.ts';
import { VisualLines } from './folds.ts';
import type { FoldRegion } from './folds.ts';

/**
 * A Monaco editor whose collapsed unchanged fragments are shown the IntelliJ way:
 * the lines are hidden and one line-high wavy separator takes their place.
 */
export class FoldedEditor {
  visual: VisualLines;
  private zoneIds: string[] = [];
  private zoneRegions = new Map<string, FoldRegion>();
  private regions: FoldRegion[] = [];
  private hoveredZone: HTMLElement | undefined;

  constructor(
    readonly editor: monaco.editor.IStandaloneCodeEditor,
    private readonly onExpand: (region: FoldRegion) => void,
  ) {
    this.visual = new VisualLines(1, []);
    editor.onMouseDown(e => {
      const region = this.regionAt(e.target);
      if (region) {
        e.event.preventDefault();
        this.onExpand(region);
      }
    });
    editor.onMouseMove(e => {
      const zone = e.target.type === monaco.editor.MouseTargetType.CONTENT_VIEW_ZONE ? this.zoneNode((e.target.detail as any)?.viewZoneId) : undefined;
      if (zone === this.hoveredZone) return;
      this.hoveredZone?.classList.remove('hovered');
      zone?.classList.add('hovered');
      this.hoveredZone = zone;
    });
    editor.onMouseLeave(() => {
      this.hoveredZone?.classList.remove('hovered');
      this.hoveredZone = undefined;
    });
  }

  private zoneNodes = new Map<string, HTMLElement>();

  private zoneNode(id: string | undefined): HTMLElement | undefined {
    return id ? this.zoneNodes.get(id) : undefined;
  }

  private regionAt(target: monaco.editor.IMouseTarget): FoldRegion | undefined {
    if (target.type !== monaco.editor.MouseTargetType.CONTENT_VIEW_ZONE) return undefined;
    return this.zoneRegions.get((target.detail as any)?.viewZoneId);
  }

  get lineHeight(): number {
    return this.editor.getOption(monaco.editor.EditorOption.lineHeight);
  }

  get lineCount(): number {
    return this.editor.getModel()?.getLineCount() ?? 1;
  }

  get folds(): FoldRegion[] {
    return this.regions;
  }

  setFolds(regions: FoldRegion[]): void {
    const lineCount = this.lineCount;
    // Monaco needs at least one visible line.
    this.regions = regions.filter(r => r.end - r.start >= 2 && r.end - r.start < lineCount);
    this.visual = new VisualLines(lineCount, this.regions);

    const lineHeight = this.lineHeight;
    this.editor.changeViewZones(accessor => {
      for (const id of this.zoneIds) accessor.removeZone(id);
      this.zoneIds = [];
      this.zoneRegions.clear();
      this.zoneNodes.clear();
      for (const r of this.regions) {
        const node = document.createElement('div');
        node.className = 'jl-fold-line';
        node.title = `${r.end - r.start} unchanged lines — click to expand`;
        // showInHiddenAreas: Monaco otherwise drops a zone whose following line is hidden
        const id = accessor.addZone({ afterLineNumber: r.start, heightInPx: lineHeight, domNode: node, showInHiddenAreas: true });
        this.zoneIds.push(id);
        this.zoneRegions.set(id, r);
        this.zoneNodes.set(id, node);
      }
    });
    (this.editor as any).setHiddenAreas(this.regions.map(r => new monaco.Range(r.start + 1, 1, r.end, 1)), 'jl-diff');
  }

  refreshVisual(): void {
    this.visual = new VisualLines(this.lineCount, this.regions);
  }

  /** DiffDrawUtil.lineToY(editor, line, lineStart): top (or bottom) of a logical line in content coordinates. */
  lineToY(line: number, lineStart = true): number {
    const lh = this.lineHeight;
    const count = this.lineCount;
    if (line < 0) return 0;
    if (line >= count) {
      // Same as the original: measured from the top of the last line.
      const tailLines = line - count + (lineStart ? 0 : 1);
      return this.visual.toVisual(count - 1) * lh + lh * tailLines;
    }
    const y = this.visual.toVisual(line) * lh;
    return lineStart ? y : y + lh;
  }

  visualLineToY(visual: number): number {
    return visual * this.lineHeight;
  }

  yToVisualLine(y: number): number {
    return Math.max(0, Math.floor(y / this.lineHeight));
  }

  get scrollTop(): number {
    return this.editor.getScrollTop();
  }

  get viewHeight(): number {
    return this.editor.getLayoutInfo().height;
  }

  get maxScrollTop(): number {
    return Math.max(0, this.editor.getScrollHeight() - this.viewHeight);
  }
}
