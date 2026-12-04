// Ported from platform/util/diff/src/com/intellij/diff/comparison/iterables/DiffIterableUtil.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).
//
// Not ported: the verification helpers (disabled outside of IntelliJ's own tests), createFragments,
// expandedIterable, extractDataRanges/LineRangeData (debug only). CancellationChecker is dropped
// everywhere: the reference run never cancels.

import { buildChanges, buildChangesInt, Change } from '../../../util/diff/Diff.ts';
import { FilesTooBigForDiffException } from '../../../util/diff/FilesTooBigForDiffException.ts';
import { check } from '../../../util/Preconditions.ts';
import type { Equatable } from '../../util/Enumerator.ts';
import { Range } from '../../util/Range.ts';
import { DiffTooBigException } from '../DiffTooBigException.ts';
import { expand } from '../TrimUtil.ts';
import { DiffChangeDiffIterable, RangesDiffIterable } from './ChangeDiffIterableBase.ts';
import { FairDiffIterableWrapper, InvertedDiffIterableWrapper } from './DiffIterable.ts';
import type { DiffIterable, FairDiffIterable } from './DiffIterable.ts';

/*
 * Compare two integer arrays
 * Kotlin: `diff(data1: IntArray, data2: IntArray, indicator)`
 */
/*
 * Compare two lists, basing on equals() and hashCode() of it's elements
 * Kotlin: `diff(objects1: List<T>, objects2: List<T>, indicator)` / `diff(data1: Array<T>, data2: Array<T>, indicator)`
 */
/** @throws DiffTooBigException */
export function diff(data1: Int32Array, data2: Int32Array): FairDiffIterable;
export function diff(data1: readonly Equatable[], data2: readonly Equatable[]): FairDiffIterable;
export function diff(data1: Int32Array | readonly Equatable[], data2: Int32Array | readonly Equatable[]): FairDiffIterable {
  try {
    const change = data1 instanceof Int32Array
      ? buildChangesInt(data1, data2 as Int32Array)
      : buildChanges(data1, data2 as readonly Equatable[]);
    return fair(create(change, data1.length, data2.length));
  }
  catch (e) {
    if (e instanceof FilesTooBigForDiffException) throw new DiffTooBigException();
    throw e;
  }
}

//
// Iterable
//

/** Kotlin: `create(change: Diff.Change?, length1, length2)` and `create(ranges: List<Range>, length1, length2)`. */
export function create(change: Change | null, length1: number, length2: number): DiffIterable;
export function create(ranges: readonly Range[], length1: number, length2: number): DiffIterable;
export function create(changes: Change | null | readonly Range[], length1: number, length2: number): DiffIterable {
  if (changes === null || changes instanceof Change) {
    return new DiffChangeDiffIterable(changes, length1, length2);
  }
  return new RangesDiffIterable(changes, length1, length2);
}

export function createUnchanged(ranges: readonly Range[], length1: number, length2: number): DiffIterable {
  return invert(create(ranges, length1, length2));
}

export function invert(iterable: DiffIterable): DiffIterable {
  return new InvertedDiffIterableWrapper(iterable);
}

export function fair(iterable: DiffIterable): FairDiffIterable {
  if (iterable instanceof FairDiffIterableWrapper) return iterable;
  return new FairDiffIterableWrapper(iterable);
}

//
// Misc
//

/**
 * Iterate both changed and unchanged ranges one-by-one.
 * Kotlin: AllRangesIterator, drained into an array of (range, equals) pairs.
 */
export function iterateAll(iterable: DiffIterable): Array<[Range, boolean]> {
  const myChanges = iterable.changes();
  let myChangesIndex = 0;
  const result: Array<[Range, boolean]> = [];

  const peekNextUnchanged = (start1: number, start2: number): Range | null => {
    const nextChange = myChangesIndex < myChanges.length ? myChanges[myChangesIndex] : null;
    const range = nextChange !== null
      ? new Range(start1, nextChange.start1, start2, nextChange.start2)
      : new Range(start1, iterable.length1, start2, iterable.length2);
    if (range.isEmpty) return null;
    return range;
  };

  let myNextUnchanged = peekNextUnchanged(0, 0);

  while (myChangesIndex < myChanges.length || myNextUnchanged !== null) {
    if (myNextUnchanged !== null) {
      const unchanged = myNextUnchanged;
      myNextUnchanged = null;
      result.push([unchanged, true]);
      continue;
    }

    const range = myChanges[myChangesIndex++];
    myNextUnchanged = peekNextUnchanged(range.end1, range.end2);
    result.push([range, false]);
  }
  return result;
}

export function getRangeDelta(range: Range): number {
  const deleted = range.end1 - range.start1;
  const inserted = range.end2 - range.start2;
  return inserted - deleted;
}

//
// Helpers
//

export abstract class ChangeBuilderBase {
  readonly length1: number;
  readonly length2: number;

  private _index1 = 0;
  private _index2 = 0;

  constructor(length1: number, length2: number) {
    this.length1 = length1;
    this.length2 = length2;
  }

  get index1(): number {
    return this._index1;
  }

  get index2(): number {
    return this._index2;
  }

  /**
   * Kotlin overloads: `markEqual(index1, index2)`, `markEqual(index1, index2, count)`,
   * `markEqual(index1, index2, end1, end2)`.
   */
  markEqual(index1: number, index2: number): void;
  markEqual(index1: number, index2: number, count: number): void;
  markEqual(index1: number, index2: number, end1: number, end2: number): void;
  markEqual(index1: number, index2: number, countOrEnd1?: number, end2?: number): void {
    let end1: number;
    if (countOrEnd1 === undefined) {
      end1 = index1 + 1;
      end2 = index2 + 1;
    }
    else if (end2 === undefined) {
      end1 = index1 + countOrEnd1;
      end2 = index2 + countOrEnd1;
    }
    else {
      end1 = countOrEnd1;
    }

    if (index1 === end1 && index2 === end2) return;

    check(this._index1 <= index1);
    check(this._index2 <= index2);
    check(index1 <= end1);
    check(index2 <= end2);

    if (this._index1 !== index1 || this._index2 !== index2) {
      this.addChange(this._index1, this._index2, index1, index2);
    }
    this._index1 = end1;
    this._index2 = end2;
  }

  protected doFinish(): void {
    check(this._index1 <= this.length1);
    check(this._index2 <= this.length2);

    if (this.length1 !== this._index1 || this.length2 !== this._index2) {
      this.addChange(this._index1, this._index2, this.length1, this.length2);
      this._index1 = this.length1;
      this._index2 = this.length2;
    }
  }

  protected abstract addChange(start1: number, start2: number, end1: number, end2: number): void;
}

export class ChangeBuilder extends ChangeBuilderBase {
  private readonly myChanges: Range[] = [];

  protected addChange(start1: number, start2: number, end1: number, end2: number): void {
    this.myChanges.push(new Range(start1, end1, start2, end2));
  }

  finish(): DiffIterable {
    this.doFinish();
    return create(this.myChanges, this.length1, this.length2);
  }
}

export class ExpandChangeBuilder extends ChangeBuilder {
  private readonly myObjects1: readonly Equatable[];
  private readonly myObjects2: readonly Equatable[];

  constructor(objects1: readonly Equatable[], objects2: readonly Equatable[]) {
    super(objects1.length, objects2.length);
    this.myObjects1 = objects1;
    this.myObjects2 = objects2;
  }

  protected addChange(start1: number, start2: number, end1: number, end2: number): void {
    const range = expand(this.myObjects1, this.myObjects2, start1, start2, end1, end2);
    if (!range.isEmpty) super.addChange(range.start1, range.start2, range.end1, range.end2);
  }
}
