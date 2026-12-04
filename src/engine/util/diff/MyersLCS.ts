// Ported from platform/util/diff/src/com/intellij/util/diff/MyersLCS.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).

import { check, IllegalStateException } from '../Preconditions.ts';
import { BitSet } from './BitSet.ts';
import { DiffConfig } from './DiffConfig.ts';
import { FilesTooBigForDiffException } from './FilesTooBigForDiffException.ts';

/**
 * Algorithm for finding the longest common subsequence of two strings
 * Based on E.W. Myers / An O(ND) Difference Algorithm and Its Variations / 1986
 * O(ND) runtime, O(N) memory
 *
 * Created by Anton Bannykh
 */
export class MyersLCS {
  private readonly first: Int32Array;
  private readonly second: Int32Array;
  private readonly start1: number;
  private readonly count1: number;
  private readonly start2: number;
  private readonly count2: number;
  private readonly changes1: BitSet;
  private readonly changes2: BitSet;

  private readonly VForward: Int32Array;
  private readonly VBackward: Int32Array;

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

    changes1.setRange(start1, start1 + count1);
    changes2.setRange(start2, start2 + count2);

    const totalSequenceLength = count1 + count2;
    this.VForward = new Int32Array(totalSequenceLength + 1);
    this.VBackward = new Int32Array(totalSequenceLength + 1);
  }

  /**
   * Runs O(ND) Myers algorithm where D is bound by A + B * sqrt(N)
   *
   * Under certains assumptions about the distribution of the elements of the sequences the expected
   * running time of the myers algorithm is O(N + D^2). Thus under given constraints it reduces to O(N).
   */
  executeLinear(): void {
    try {
      const threshold = 20000 + 10 * Math.floor(Math.sqrt(this.count1 + this.count2));
      this.executeImpl(threshold, false);
    }
    catch (e) {
      if (e instanceof FilesTooBigForDiffException) throw new IllegalStateException(e.message); // should not happen
      throw e;
    }
  }

  execute(): void {
    try {
      this.executeImpl(this.count1 + this.count2, false);
    }
    catch (e) {
      if (e instanceof FilesTooBigForDiffException) throw new IllegalStateException(e.message); // should not happen
      throw e;
    }
  }

  /** @throws FilesTooBigForDiffException */
  executeWithThreshold(): void {
    const threshold = Math.max(20000 + 10 * Math.floor(Math.sqrt(this.count1 + this.count2)),
                               DiffConfig.DELTA_THRESHOLD_SIZE);
    this.executeImpl(threshold, true);
  }

  /** Kotlin: `private fun execute(threshold: Int, throwException: Boolean)`. */
  private executeImpl(threshold: number, throwException: boolean): void {
    if (this.count1 === 0 || this.count2 === 0) return;
    this.executeRange(0, this.count1, 0, this.count2, Math.min(threshold, this.count1 + this.count2), throwException);
  }

  //LCS( old[oldStart, oldEnd), new[newStart, newEnd) )
  /** Kotlin: `private fun execute(oldStart, oldEnd, newStart, newEnd, differenceEstimate, throwException)`. */
  private executeRange(oldStart: number, oldEnd: number, newStart: number, newEnd: number, differenceEstimate: number,
                       throwException: boolean): void {
    check(oldStart <= oldEnd && newStart <= newEnd);
    if (oldStart < oldEnd && newStart < newEnd) {
      const VForward = this.VForward;
      const VBackward = this.VBackward;
      const oldLength = oldEnd - oldStart;
      const newLength = newEnd - newStart;
      VForward[newLength + 1] = 0;
      VBackward[newLength + 1] = 0;
      const halfD = (differenceEstimate + 1) >> 1;
      let xx: number;
      let kk: number;
      let td: number;
      td = -1;
      kk = td;
      xx = kk;

      loop: for (let d = 0; d <= halfD; d++) {
        const L = newLength + Math.max(-d, -newLength + ((d ^ newLength) & 1));
        const R = newLength + Math.min(d, oldLength - ((d ^ oldLength) & 1));
        for (let k = L; k <= R; k += 2) {
          let x = k === L || k !== R && VForward[k - 1] < VForward[k + 1] ? VForward[k + 1] : VForward[k - 1] + 1;
          const y = x - k + newLength;
          x += this.commonSubsequenceLengthForward(oldStart + x, newStart + y,
                                                   Math.min(oldEnd - oldStart - x, newEnd - newStart - y));
          VForward[k] = x;
        }

        if ((oldLength - newLength) % 2 !== 0) {
          for (let k = L; k <= R; k += 2) {
            if (oldLength - (d - 1) <= k && k <= oldLength + (d - 1)) {
              if (VForward[k] + VBackward[newLength + oldLength - k] >= oldLength) {
                xx = VForward[k];
                kk = k;
                td = 2 * d - 1;
                break loop;
              }
            }
          }
        }

        for (let k = L; k <= R; k += 2) {
          let x = k === L || k !== R && VBackward[k - 1] < VBackward[k + 1] ? VBackward[k + 1] : VBackward[k - 1] + 1;
          const y = x - k + newLength;
          x += this.commonSubsequenceLengthBackward(oldEnd - 1 - x, newEnd - 1 - y,
                                                    Math.min(oldEnd - oldStart - x, newEnd - newStart - y));
          VBackward[k] = x;
        }

        if ((oldLength - newLength) % 2 === 0) {
          for (let k = L; k <= R; k += 2) {
            if (oldLength - d <= k && k <= oldLength + d) {
              if (VForward[oldLength + newLength - k] + VBackward[k] >= oldLength) {
                xx = oldLength - VBackward[k];
                kk = oldLength + newLength - k;
                td = 2 * d;
                break loop;
              }
            }
          }
        }
      }

      if (td > 1) {
        const yy = xx - kk + newLength;
        const oldDiff = (td + 1) >> 1;
        if (0 < xx && 0 < yy) this.executeRange(oldStart, oldStart + xx, newStart, newStart + yy, oldDiff, throwException);
        if (oldStart + xx < oldEnd && newStart + yy < newEnd) this.executeRange(oldStart + xx, oldEnd, newStart + yy, newEnd, td - oldDiff, throwException);
      }
      else if (td >= 0) {
        let x = oldStart;
        let y = newStart;
        while (x < oldEnd && y < newEnd) {
          const commonLength = this.commonSubsequenceLengthForward(x, y, Math.min(oldEnd - x, newEnd - y));
          if (commonLength > 0) {
            this.addUnchanged(x, y, commonLength);
            x += commonLength;
            y += commonLength;
          }
          else if (oldEnd - oldStart > newEnd - newStart) {
            ++x;
          }
          else {
            ++y;
          }
        }
      }
      else {
        //The difference is more than the given estimate
        if (throwException) throw new FilesTooBigForDiffException();
      }
    }
  }

  private addUnchanged(start1: number, start2: number, count: number): void {
    this.changes1.setRange(this.start1 + start1, this.start1 + start1 + count, false);
    this.changes2.setRange(this.start2 + start2, this.start2 + start2 + count, false);
  }

  private commonSubsequenceLengthForward(oldIndex: number, newIndex: number, maxLength: number): number {
    const first = this.first;
    const second = this.second;
    let x = this.start1 + oldIndex;
    let y = this.start2 + newIndex;

    maxLength = Math.min(maxLength, Math.min(this.count1 - oldIndex, this.count2 - newIndex));
    const startX = x;
    while (x - startX < maxLength && first[x] === second[y]) {
      ++x;
      ++y;
    }
    return x - startX;
  }

  private commonSubsequenceLengthBackward(oldIndex: number, newIndex: number, maxLength: number): number {
    const first = this.first;
    const second = this.second;
    let x = this.start1 + oldIndex;
    let y = this.start2 + newIndex;

    maxLength = Math.min(maxLength, Math.min(oldIndex, newIndex) + 1);
    const startX = x;
    while (startX - x < maxLength && first[x] === second[y]) {
      --x;
      --y;
    }
    return startX - x;
  }

  get changes(): BitSet[] {
    return [this.changes1, this.changes2];
  }
}
