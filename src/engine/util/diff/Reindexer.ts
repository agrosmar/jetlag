// Ported from platform/util/diff/src/com/intellij/util/diff/Reindexer.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0). The @TestOnly members are not ported.

import { IllegalArgumentException, IndexOutOfBoundsException } from '../Preconditions.ts';
import { BitSet } from './BitSet.ts';
import type { LCSBuilder } from './LCSBuilder.ts';

export class Reindexer {
  private readonly myOldIndices: Int32Array[] = [new Int32Array(0), new Int32Array(0)];
  private readonly myOriginalLengths: number[] = [-1, -1];
  private readonly myDiscardedLengths: number[] = [-1, -1];

  discardUnique(ints1: Int32Array, ints2: Int32Array): Int32Array[] {
    const discarded1 = this.discard(ints2, ints1, 0);
    return [discarded1, this.discard(discarded1, ints2, 1)];
  }

  private discard(needed: Int32Array, toDiscard: Int32Array, arrayIndex: number): Int32Array {
    this.myOriginalLengths[arrayIndex] = toDiscard.length;
    const sorted1 = createSorted(needed);
    const discarded = new Int32Array(toDiscard.length);
    const oldIndices = new Int32Array(toDiscard.length);
    let size = 0;
    for (let i = 0; i < toDiscard.length; i++) {
      const index = toDiscard[i];
      if (binarySearch(sorted1, index) >= 0) {
        discarded[size] = index;
        oldIndices[size] = i;
        size++;
      }
    }
    this.myOldIndices[arrayIndex] = oldIndices.slice(0, size);
    this.myDiscardedLengths[arrayIndex] = size;
    return discarded.slice(0, size);
  }

  reindex(discardedChanges: BitSet[], builder: LCSBuilder): void {
    let changes1: BitSet;
    let changes2: BitSet;

    const myOldIndices = this.myOldIndices;
    const myOriginalLengths = this.myOriginalLengths;
    const myDiscardedLengths = this.myDiscardedLengths;

    if (myDiscardedLengths[0] === myOriginalLengths[0] && myDiscardedLengths[1] === myOriginalLengths[1]) {
      changes1 = discardedChanges[0];
      changes2 = discardedChanges[1];
    }
    else {
      changes1 = new BitSet(myOriginalLengths[0]);
      changes2 = new BitSet(myOriginalLengths[1]);
      let x = 0;
      let y = 0;
      while (x < myDiscardedLengths[0] || y < myDiscardedLengths[1]) {
        if ((x < myDiscardedLengths[0] && y < myDiscardedLengths[1]) && !discardedChanges[0].get(x) && !discardedChanges[1].get(y)) {
          x = increment(myOldIndices[0], x, changes1, myOriginalLengths[0]);
          y = increment(myOldIndices[1], y, changes2, myOriginalLengths[1]);
        }
        else if (discardedChanges[0].get(x)) {
          changes1.set(getOriginal(myOldIndices[0], x), true);
          x = increment(myOldIndices[0], x, changes1, myOriginalLengths[0]);
        }
        else if (discardedChanges[1].get(y)) {
          changes2.set(getOriginal(myOldIndices[1], y), true);
          y = increment(myOldIndices[1], y, changes2, myOriginalLengths[1]);
        }
      }
      if (myDiscardedLengths[0] === 0) {
        changes1.setRange(0, myOriginalLengths[0]);
      }
      else {
        changes1.setRange(0, myOldIndices[0][0]);
      }
      if (myDiscardedLengths[1] === 0) {
        changes2.setRange(0, myOriginalLengths[1]);
      }
      else {
        changes2.setRange(0, myOldIndices[1][0]);
      }
    }

    let x = 0;
    let y = 0;
    while (x < myOriginalLengths[0] && y < myOriginalLengths[1]) {
      const startX = x;
      while (x < myOriginalLengths[0] && y < myOriginalLengths[1] && !changes1.get(x) && !changes2.get(y)) {
        x++;
        y++;
      }
      if (x > startX) builder.addEqual(x - startX);
      let dx = 0;
      let dy = 0;
      while (x < myOriginalLengths[0] && changes1.get(x)) {
        dx++;
        x++;
      }
      while (y < myOriginalLengths[1] && changes2.get(y)) {
        dy++;
        y++;
      }
      if (dx !== 0 || dy !== 0) builder.addChange(dx, dy);
    }
    if (x !== myOriginalLengths[0] || y !== myOriginalLengths[1]) builder.addChange(myOriginalLengths[0] - x, myOriginalLengths[1] - y);
  }
}

function createSorted(ints1: Int32Array): Int32Array {
  const sorted1 = ints1.slice();
  sorted1.sort();
  return sorted1;
}

function getOriginal(indexes: Int32Array, i: number): number {
  return indexes[i];
}

function increment(indexes: Int32Array, i: number, set: BitSet, length: number): number {
  if (i + 1 < indexes.length) {
    set.setRange(indexes[i] + 1, indexes[i + 1]);
  }
  else {
    set.setRange(indexes[i] + 1, length);
  }
  return i + 1;
}

/** Kotlin: `internal fun IntArray.binarySearch(element, fromIndex = 0, toIndex = size)`. */
export function binarySearch(array: Int32Array, element: number, fromIndex: number = 0, toIndex: number = array.length): number {
  rangeCheck(array.length, fromIndex, toIndex);

  let l = fromIndex;
  let r = toIndex - 1;

  while (l <= r) {
    const m = (l + r) >> 1;
    const midElement = array[m];

    if (midElement < element) {
      l = m + 1;
    }
    else if (midElement > element) {
      r = m - 1;
    }
    else {
      return m;
    }
  }
  return -(l + 1);
}

function rangeCheck(size: number, fromIndex: number, toIndex: number): void {
  if (fromIndex > toIndex) throw new IllegalArgumentException(`fromIndex (${fromIndex}) is greater than toIndex (${toIndex}).`);
  if (fromIndex < 0) throw new IndexOutOfBoundsException(`fromIndex (${fromIndex}) is less than zero.`);
  if (toIndex > size) throw new IndexOutOfBoundsException(`toIndex (${toIndex}) is greater than size (${size}).`);
}
