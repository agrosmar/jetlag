// Ported from platform/util/diff/src/com/intellij/diff/comparison/iterables/DiffIterable.kt,
// FairDiffIterable.kt, FairDiffIterableWrapper.kt and InvertedDiffIterableWrapper.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).
//
// The Kotlin interfaces return lazy Iterators; here changes()/unchanged() return arrays that are built
// by the same iterator logic (see ChangeDiffIterableBase.ts). No caller stops an iteration early, so the
// result is the same.

import type { Range } from '../../util/Range.ts';

/**
 * Represents computed differences between two sequences.
 *
 * All [Range] are not empty (have at least one element in one of the sides). Ranges do not overlap.
 *
 * Differences are NOT guaranteed to be 'squashed': there could be two changed [Range] with
 * `(range1.end1 == range2.start1 && range1.end2 == range2.start2)` in case they are assigned to
 * different change lists.
 */
export interface DiffIterable {
  /** length of the first sequence */
  readonly length1: number;

  /** length of the second sequence */
  readonly length2: number;

  changes(): Range[];

  unchanged(): Range[];

  iterateChanges(): Range[];

  iterateUnchanged(): Range[];
}

/**
 * Marker interface indicating that elements are compared one-by-one.
 *
 * If range [a, b) is equal to [a', b'), than element(a + i) is equal to element(a' + i) for all i in [0, b-a)
 * Therefore, [unchanged] ranges are guaranteed to have [DiffIterableUtil.getRangeDelta] equal to 0.
 */
export interface FairDiffIterable extends DiffIterable {
  readonly isFairDiffIterable: true;
}

export class FairDiffIterableWrapper implements FairDiffIterable {
  readonly isFairDiffIterable = true as const;
  private readonly myIterable: DiffIterable;

  constructor(iterable: DiffIterable) {
    this.myIterable = iterable;
  }

  get length1(): number {
    return this.myIterable.length1;
  }

  get length2(): number {
    return this.myIterable.length2;
  }

  changes(): Range[] {
    return this.myIterable.changes();
  }

  unchanged(): Range[] {
    return this.myIterable.unchanged();
  }

  iterateChanges(): Range[] {
    return this.changes();
  }

  iterateUnchanged(): Range[] {
    return this.unchanged();
  }
}

export class InvertedDiffIterableWrapper implements DiffIterable {
  private readonly myIterable: DiffIterable;

  constructor(iterable: DiffIterable) {
    this.myIterable = iterable;
  }

  get length1(): number {
    return this.myIterable.length1;
  }

  get length2(): number {
    return this.myIterable.length2;
  }

  changes(): Range[] {
    return this.myIterable.unchanged();
  }

  unchanged(): Range[] {
    return this.myIterable.changes();
  }

  iterateChanges(): Range[] {
    return this.changes();
  }

  iterateUnchanged(): Range[] {
    return this.unchanged();
  }
}
