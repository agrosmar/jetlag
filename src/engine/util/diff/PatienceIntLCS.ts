// Ported from platform/util/diff/src/com/intellij/util/diff/PatienceIntLCS.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).

import { check } from '../Preconditions.ts';
import { BitSet } from './BitSet.ts';
import { FilesTooBigForDiffException } from './FilesTooBigForDiffException.ts';
import { MyersLCS } from './MyersLCS.ts';
import { UniqueLCS } from './UniqueLCS.ts';

export class PatienceIntLCS {
  private readonly first: Int32Array;
  private readonly second: Int32Array;
  private readonly start1: number;
  private readonly count1: number;
  private readonly start2: number;
  private readonly count2: number;
  private readonly changes1: BitSet;
  private readonly changes2: BitSet;

  /** Kotlin has two constructors: (first, second) and the full one. */
  constructor(first: Int32Array, second: Int32Array,
              start1: number = 0, count1: number = first.length,
              start2: number = 0, count2: number = second.length,
              changes1: BitSet = new BitSet(first.length), changes2: BitSet = new BitSet(second.length)) {
    this.first = first;
    this.second = second;
    this.start1 = start1;
    this.count1 = count1;
    this.start2 = start2;
    this.count2 = count2;
    this.changes1 = changes1;
    this.changes2 = changes2;
  }

  /** @throws FilesTooBigForDiffException */
  execute(failOnSmallReduction: boolean = false): void {
    const thresholdCheckCounter = failOnSmallReduction ? 2 : -1;
    this.executeRange(this.start1, this.count1, this.start2, this.count2, thresholdCheckCounter);
  }

  /** Kotlin: `private fun execute(start1, count1, start2, count2, thresholdCheckCounter)`. */
  private executeRange(start1: number, count1: number, start2: number, count2: number, thresholdCheckCounter: number): void {
    if (count1 === 0 && count2 === 0) {
      return;
    }

    if (count1 === 0 || count2 === 0) {
      this.addChange(start1, count1, start2, count2);
      return;
    }

    const startOffset = this.matchForward(start1, count1, start2, count2);
    start1 += startOffset;
    start2 += startOffset;
    count1 -= startOffset;
    count2 -= startOffset;

    const endOffset = this.matchBackward(start1, count1, start2, count2);
    count1 -= endOffset;
    count2 -= endOffset;

    if (count1 === 0 || count2 === 0) {
      this.addChange(start1, count1, start2, count2);
    }
    else {
      if (thresholdCheckCounter === 0) this.checkReduction(count1, count2);
      thresholdCheckCounter = Math.max(-1, thresholdCheckCounter - 1);

      const uniqueLCS = new UniqueLCS(this.first, this.second, start1, count1, start2, count2);
      const matching = uniqueLCS.execute();

      if (matching === null) {
        if (thresholdCheckCounter >= 0) this.checkReduction(count1, count2);
        const intLCS = new MyersLCS(this.first, this.second, start1, count1, start2, count2, this.changes1, this.changes2);
        intLCS.executeLinear();
      }
      else {
        let s1: number;
        let s2: number;
        let c1: number;
        let c2: number;
        const matched = matching[0].length;
        check(matched > 0);

        c1 = matching[0][0];
        c2 = matching[1][0];

        this.executeRange(start1, c1, start2, c2, thresholdCheckCounter);

        for (let i = 1; i < matching[0].length; i++) {
          s1 = matching[0][i - 1] + 1;
          s2 = matching[1][i - 1] + 1;

          c1 = matching[0][i] - s1;
          c2 = matching[1][i] - s2;

          if (c1 > 0 || c2 > 0) {
            this.executeRange(start1 + s1, c1, start2 + s2, c2, thresholdCheckCounter);
          }
        }

        if (matching[0][matched - 1] === count1 - 1) {
          s1 = count1 - 1;
          c1 = 0;
        }
        else {
          s1 = matching[0][matched - 1] + 1;
          c1 = count1 - s1;
        }
        if (matching[1][matched - 1] === count2 - 1) {
          s2 = count2 - 1;
          c2 = 0;
        }
        else {
          s2 = matching[1][matched - 1] + 1;
          c2 = count2 - s2;
        }

        this.executeRange(start1 + s1, c1, start2 + s2, c2, thresholdCheckCounter);
      }
    }
  }

  private matchForward(start1: number, count1: number, start2: number, count2: number): number {
    const size = Math.min(count1, count2);
    let idx = 0;
    for (let i = 0; i < size; i++) {
      if (this.first[start1 + i] !== this.second[start2 + i]) break;
      ++idx;
    }
    return idx;
  }

  private matchBackward(start1: number, count1: number, start2: number, count2: number): number {
    const size = Math.min(count1, count2);
    let idx = 0;
    for (let i = 1; i <= size; i++) {
      if (this.first[start1 + count1 - i] !== this.second[start2 + count2 - i]) break;
      ++idx;
    }
    return idx;
  }

  private addChange(start1: number, count1: number, start2: number, count2: number): void {
    this.changes1.setRange(start1, start1 + count1);
    this.changes2.setRange(start2, start2 + count2);
  }

  get changes(): BitSet[] {
    return [this.changes1, this.changes2];
  }

  /** @throws FilesTooBigForDiffException */
  private checkReduction(count1: number, count2: number): void {
    if (count1 * 2 < this.count1) return;
    if (count2 * 2 < this.count2) return;
    throw new FilesTooBigForDiffException();
  }
}
