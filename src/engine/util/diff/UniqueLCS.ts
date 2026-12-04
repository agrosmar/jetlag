// Ported from platform/util/diff/src/com/intellij/util/diff/UniqueLCS.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).

import { check } from '../Preconditions.ts';
import { binarySearch as intArrayBinarySearch } from './Reindexer.ts';

export class UniqueLCS {
  private readonly first: Int32Array;
  private readonly second: Int32Array;
  private readonly start1: number;
  private readonly count1: number;
  private readonly start2: number;
  private readonly count2: number;

  constructor(first: Int32Array, second: Int32Array,
              start1: number = 0, count1: number = first.length,
              start2: number = 0, count2: number = second.length) {
    this.first = first;
    this.second = second;
    this.start1 = start1;
    this.count1 = count1;
    this.start2 = start2;
    this.count2 = count2;
  }

  execute(): Int32Array[] | null {
    const first = this.first;
    const second = this.second;
    const start1 = this.start1;
    const count1 = this.count1;
    const start2 = this.start2;
    const count2 = this.count2;

    // map: key -> (offset1 + 1)
    // match: offset1 -> (offset2 + 1)
    const map = new Map<number, number>();
    const match = new Int32Array(count1);

    for (let i = 0; i < count1; i++) {
      const index = start1 + i;
      const value = map.get(first[index]) ?? 0;

      if (value === -1) continue;
      if (value === 0) {
        map.set(first[index], i + 1);
      }
      else {
        map.set(first[index], -1);
      }
    }

    let count = 0;
    for (let i = 0; i < count2; i++) {
      const index = start2 + i;
      const value = map.get(second[index]) ?? 0;

      if (value === 0 || value === -1) continue;
      if (match[value - 1] === 0) {
        match[value - 1] = i + 1;
        count++;
      }
      else {
        match[value - 1] = 0;
        map.set(second[index], -1);
        count--;
      }
    }

    if (count === 0) {
      return null;
    }

    // Largest increasing subsequence on unique elements
    const sequence = new Int32Array(count);
    const lastElement = new Int32Array(count);
    const predecessor = new Int32Array(count1);

    let length = 0;
    for (let i = 0; i < count1; i++) {
      if (match[i] === 0) continue;

      const j = binarySearch(sequence, match[i], length);
      if (j === length || match[i] < sequence[j]) {
        sequence[j] = match[i];
        lastElement[j] = i;
        predecessor[i] = j > 0 ? lastElement[j - 1] : -1;
        if (j === length) {
          length++;
        }
      }
    }

    const ret = [new Int32Array(length), new Int32Array(length)];

    let i = length - 1;
    let curr = lastElement[length - 1];
    while (curr !== -1) {
      ret[0][i] = curr;
      ret[1][i] = match[curr] - 1;
      i--;
      curr = predecessor[curr];
    }

    return ret;
  }
}

// find max i: a[i] < val
// return i + 1
// assert a[i] != val
function binarySearch(sequence: Int32Array, value: number, length: number): number {
  const i = intArrayBinarySearch(sequence, value, 0, length);
  check(i < 0);
  return -i - 1;
}
