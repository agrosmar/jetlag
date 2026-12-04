// Collapsing of unchanged fragments, following com.intellij.diff.tools.util.FoldingModelSupport:
// between two changes up to three nested fold blocks exist, keeping `range`, `2*range` and `4*range`
// context lines; expanding the visible (outermost) block reveals the next inner one.

export interface LineRange { start: number; end: number }

export interface FoldGroup {
  key: string;
  /** blocks[level][side]: lines hidden at that nesting level, or null when shorter than 2 lines. */
  blocks: (LineRange | null)[][];
}

function bound(value: number, lower: number, upper: number): number {
  return Math.max(lower, Math.min(value, upper));
}

/** getRangeShift */
function rangeShift(range: number, level: number): number {
  switch (level) {
    case 0: return range;
    case 1: return range * 2;
    case 2: return range * 4;
    default: return -1;
  }
}

/**
 * FoldingBuilderBase.build. `changes[i]` holds [start, end) per side: [s1, e1, s2, e2, ...].
 */
export function buildFoldGroups(changes: number[][], lineCounts: number[], range: number): FoldGroup[] {
  const sides = lineCounts.length;
  const groups: FoldGroup[] = [];
  if (range < 0 || changes.length === 0) return groups;

  const addGroup = (starts: number[], ends: number[]) => {
    const blocks: (LineRange | null)[][] = [];
    for (let level = 0; ; level++) {
      const shift = rangeShift(range, level);
      if (shift === -1) break;
      const regions: (LineRange | null)[] = [];
      let hasFolding = false;
      for (let i = 0; i < sides; i++) {
        const s = bound(starts[i] + shift, 0, lineCounts[i]);
        const e = bound(ends[i] - shift, 0, lineCounts[i]);
        if (e - s < 2) regions.push(null);
        else { regions.push({ start: s, end: e }); hasFolding = true; }
      }
      if (hasFolding) blocks.push(regions);
    }
    if (blocks.length > 0) groups.push({ key: starts.map(s => (Number.isFinite(s) ? s : 'x')).join(':'), blocks });
  };

  let last: number[] = new Array(sides).fill(-Infinity);
  for (const c of changes) {
    const starts = last;
    const ends: number[] = [];
    const next: number[] = [];
    for (let i = 0; i < sides; i++) {
      ends.push(c[i * 2]);
      next.push(c[i * 2 + 1]);
    }
    addGroup(starts, ends);
    last = next;
  }
  addGroup(last, new Array(sides).fill(Infinity));
  return groups;
}

export interface FoldRegion extends LineRange {
  group: FoldGroup;
}

/** The region currently collapsed on `side` for every group, given how many levels the user expanded. */
export function visibleFolds(groups: FoldGroup[], expanded: Map<string, number>, side: number): FoldRegion[] {
  const out: FoldRegion[] = [];
  for (const g of groups) {
    const level = expanded.get(g.key) ?? 0;
    const block = g.blocks[level];
    const r = block?.[side];
    if (r) out.push({ start: r.start, end: r.end, group: g });
  }
  return out;
}

/**
 * Visual line arithmetic of an editor whose folds each occupy exactly one visual line
 * (the wavy separator), with all lines of equal height.
 */
export class VisualLines {
  constructor(readonly lineCount: number, readonly folds: LineRange[]) {}

  /** Logical line -> visual line. A line inside a fold maps to the fold's line; lines past the end continue linearly. */
  toVisual(line: number): number {
    let hidden = 0;
    for (const f of this.folds) {
      if (line < f.start) break;
      if (line < f.end) return f.start - hidden;
      hidden += f.end - f.start - 1;
    }
    return line - hidden;
  }

  /** Visual line -> logical line (the first line of a fold for its separator line), clamped to the document. */
  toLogical(visual: number): number {
    let hidden = 0;
    for (const f of this.folds) {
      const foldVisual = f.start - hidden;
      if (visual < foldVisual) break;
      if (visual === foldVisual) return f.start;
      hidden += f.end - f.start - 1;
    }
    return Math.max(0, Math.min(visual + hidden, this.lineCount - 1));
  }

  isFoldLine(visual: number): boolean {
    let hidden = 0;
    for (const f of this.folds) {
      const foldVisual = f.start - hidden;
      if (visual < foldVisual) return false;
      if (visual === foldVisual) return true;
      hidden += f.end - f.start - 1;
    }
    return false;
  }

  get visualCount(): number {
    let hidden = 0;
    for (const f of this.folds) hidden += f.end - f.start - 1;
    return this.lineCount - hidden;
  }
}
