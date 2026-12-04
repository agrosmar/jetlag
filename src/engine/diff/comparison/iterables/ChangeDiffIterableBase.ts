// Ported from platform/util/diff/src/com/intellij/diff/comparison/iterables/ChangeDiffIterableBase.kt,
// DiffChangeDiffIterable.kt, RangesDiffIterable.kt and SubiterableDiffIterable.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).
// Not ported (not used by the pipeline): DiffFragmentsDiffIterable, ExpandedDiffIterable.

import type { Change } from '../../../util/diff/Diff.ts';
import { check } from '../../../util/Preconditions.ts';
import { Range } from '../../util/Range.ts';
import type { DiffIterable } from './DiffIterable.ts';

interface ChangeIterable {
  valid(): boolean;

  next(): void;

  readonly start1: number;

  readonly start2: number;

  readonly end1: number;

  readonly end2: number;
}

export abstract class ChangeDiffIterableBase implements DiffIterable {
  readonly length1: number;
  readonly length2: number;

  constructor(length1: number, length2: number) {
    this.length1 = length1;
    this.length2 = length2;
  }

  /** Kotlin: ChangedIterator, drained into an array. */
  changes(): Range[] {
    const myIterable = this.createChangeIterable();
    const result: Range[] = [];
    while (myIterable.valid()) {
      const range = new Range(myIterable.start1, myIterable.end1, myIterable.start2, myIterable.end2);
      myIterable.next();
      result.push(range);
    }
    return result;
  }

  /** Kotlin: UnchangedIterator, drained into an array. */
  unchanged(): Range[] {
    const myIterable = this.createChangeIterable();
    const myLength1 = this.length1;
    const myLength2 = this.length2;
    const result: Range[] = [];

    let lastIndex1 = 0;
    let lastIndex2 = 0;

    if (myIterable.valid()) {
      if (myIterable.start1 === 0 && myIterable.start2 === 0) {
        lastIndex1 = myIterable.end1;
        lastIndex2 = myIterable.end2;
        myIterable.next();
      }
    }

    while (myIterable.valid() || (lastIndex1 !== myLength1 || lastIndex2 !== myLength2)) {
      if (myIterable.valid()) {
        check((myIterable.start1 >= lastIndex1) || (myIterable.start2 >= lastIndex2));
        const chunk = new Range(lastIndex1, myIterable.start1, lastIndex2, myIterable.start2);

        lastIndex1 = myIterable.end1;
        lastIndex2 = myIterable.end2;

        myIterable.next();

        result.push(chunk);
      }
      else {
        check((myLength1 - lastIndex1 !== 0) || (myLength2 - lastIndex2 !== 0));
        const chunk = new Range(lastIndex1, myLength1, lastIndex2, myLength2);

        lastIndex1 = myLength1;
        lastIndex2 = myLength2;

        result.push(chunk);
      }
    }
    return result;
  }

  iterateChanges(): Range[] {
    return this.changes();
  }

  iterateUnchanged(): Range[] {
    return this.unchanged();
  }

  protected abstract createChangeIterable(): ChangeIterable;
}

//
// DiffChangeDiffIterable.kt
//

export class DiffChangeDiffIterable extends ChangeDiffIterableBase {
  private readonly myChange: Change | null;

  constructor(change: Change | null, length1: number, length2: number) {
    super(length1, length2);
    this.myChange = change;
  }

  protected createChangeIterable(): ChangeIterable {
    return new DiffChangeChangeIterable(this.myChange);
  }
}

class DiffChangeChangeIterable implements ChangeIterable {
  private myChange: Change | null;

  constructor(change: Change | null) {
    this.myChange = change;
  }

  valid(): boolean {
    return this.myChange !== null;
  }

  next(): void {
    this.myChange = this.myChange!.link;
  }

  get start1(): number {
    return this.myChange!.line0;
  }

  get start2(): number {
    return this.myChange!.line1;
  }

  get end1(): number {
    return this.myChange!.line0 + this.myChange!.deleted;
  }

  get end2(): number {
    return this.myChange!.line1 + this.myChange!.inserted;
  }
}

//
// RangesDiffIterable.kt
//

export class RangesDiffIterable extends ChangeDiffIterableBase {
  private readonly myRanges: readonly Range[];

  constructor(ranges: readonly Range[], length1: number, length2: number) {
    super(length1, length2);
    this.myRanges = ranges;
  }

  protected createChangeIterable(): ChangeIterable {
    return new RangesChangeIterable(this.myRanges);
  }
}

class RangesChangeIterable implements ChangeIterable {
  private readonly myRanges: readonly Range[];
  private myIndex = 0;
  private myLast: Range | null = null;

  constructor(ranges: readonly Range[]) {
    this.myRanges = ranges;
    this.next();
  }

  valid(): boolean {
    return this.myLast !== null;
  }

  next(): void {
    this.myLast = this.myIndex < this.myRanges.length ? this.myRanges[this.myIndex++] : null;
  }

  get start1(): number {
    return this.myLast!.start1;
  }

  get start2(): number {
    return this.myLast!.start2;
  }

  get end1(): number {
    return this.myLast!.end1;
  }

  get end2(): number {
    return this.myLast!.end2;
  }
}

//
// SubiterableDiffIterable.kt
//

export class SubiterableDiffIterable extends ChangeDiffIterableBase {
  private readonly myChanged: readonly Range[];
  private readonly myStart1: number;
  private readonly myEnd1: number;
  private readonly myStart2: number;
  private readonly myEnd2: number;
  private readonly myFirstIndex: number;

  /**
   * @param firstIndex First range in `changed` that might affects our range.
   * This is an optimization to avoid O(changed.size) lookups of the first element for each subIterable.
   */
  constructor(changed: readonly Range[], start1: number, end1: number, start2: number, end2: number, firstIndex: number) {
    super(end1 - start1, end2 - start2);
    this.myChanged = changed;
    this.myStart1 = start1;
    this.myEnd1 = end1;
    this.myStart2 = start2;
    this.myEnd2 = end2;
    this.myFirstIndex = firstIndex;
  }

  protected createChangeIterable(): ChangeIterable {
    return new SubiterableChangeIterable(this.myChanged, this.myStart1, this.myEnd1, this.myStart2, this.myEnd2, this.myFirstIndex);
  }
}

class SubiterableChangeIterable implements ChangeIterable {
  private readonly myChanged: readonly Range[];
  private readonly myStart1: number;
  private readonly myEnd1: number;
  private readonly myStart2: number;
  private readonly myEnd2: number;
  private myIndex: number;
  private myLast: Range | null = null;

  constructor(changed: readonly Range[], start1: number, end1: number, start2: number, end2: number, index: number) {
    this.myChanged = changed;
    this.myStart1 = start1;
    this.myEnd1 = end1;
    this.myStart2 = start2;
    this.myEnd2 = end2;
    this.myIndex = index;
    this.next();
  }

  valid(): boolean {
    return this.myLast !== null;
  }

  next(): void {
    this.myLast = null;

    while (this.myIndex < this.myChanged.length) {
      const range = this.myChanged[this.myIndex];
      this.myIndex++;

      if (range.end1 < this.myStart1 || range.end2 < this.myStart2) continue;
      if (range.start1 > this.myEnd1 || range.start2 > this.myEnd2) break;

      const newRange = new Range(Math.max(this.myStart1, range.start1) - this.myStart1, Math.min(this.myEnd1, range.end1) - this.myStart1,
                                 Math.max(this.myStart2, range.start2) - this.myStart2, Math.min(this.myEnd2, range.end2) - this.myStart2);
      if (newRange.isEmpty) continue;

      this.myLast = newRange;
      break;
    }
  }

  get start1(): number {
    return this.myLast!.start1;
  }

  get start2(): number {
    return this.myLast!.start2;
  }

  get end1(): number {
    return this.myLast!.end1;
  }

  get end2(): number {
    return this.myLast!.end2;
  }
}
