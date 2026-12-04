// Ported from platform/util/diff/src/com/intellij/diff/comparison/ChunkOptimizer.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).

import type { Equatable } from '../util/Enumerator.ts';
import { Range } from '../util/Range.ts';
import { Side } from '../util/Side.ts';
import type { Line } from './ByLineRt.ts';
import { NewlineChunk } from './ByWordRt.ts';
import type { InlineChunk } from './ByWordRt.ts';
import { getUnimportantLineCharCount } from './ComparisonUtil.ts';
import { createUnchanged, fair } from './iterables/DiffIterableUtil.ts';
import type { FairDiffIterable } from './iterables/DiffIterable.ts';
import { expandBackward, expandForward, isSpaceEnterOrTab } from './TrimUtil.ts';

abstract class ChunkOptimizer<T extends Equatable> {
  protected readonly myData1: readonly T[];
  protected readonly myData2: readonly T[];
  private readonly myIterable: FairDiffIterable;

  private readonly myRanges: Range[] = [];

  constructor(data1: readonly T[], data2: readonly T[], iterable: FairDiffIterable) {
    this.myData1 = data1;
    this.myData2 = data2;
    this.myIterable = iterable;
  }

  build(): FairDiffIterable {
    for (const range of this.myIterable.iterateUnchanged()) {
      this.myRanges.push(range);
      this.processLastRanges();
    }

    return fair(createUnchanged(this.myRanges, this.myData1.length, this.myData2.length));
  }

  private processLastRanges(): void {
    const myRanges = this.myRanges;
    // Kotlin calls processLastRanges() recursively after merging two chunks (a tail call); a loop is used here.
    while (true) {
      if (myRanges.length < 2) return; // nothing to do

      const range1 = myRanges[myRanges.length - 2];
      const range2 = myRanges[myRanges.length - 1];
      if (range1.end1 !== range2.start1 && range1.end2 !== range2.start2) {
        // if changes do not touch and we still can perform one of these optimisations,
        // it means that given DiffIterable is not LCS (because we can build a smaller one). This should not happen.
        return;
      }

      const count1 = range1.end1 - range1.start1;
      const count2 = range2.end1 - range2.start1;

      const equalForward = expandForward(this.myData1, this.myData2, range1.end1, range1.end2, range1.end1 + count2, range1.end2 + count2);
      const equalBackward = expandBackward(this.myData1, this.myData2, range2.start1 - count1, range2.start2 - count1, range2.start1, range2.start2);

      // nothing to do
      if (equalForward === 0 && equalBackward === 0) return;

      // merge chunks left [A]B[B] -> [AB]B
      if (equalForward === count2) {
        myRanges.pop();
        myRanges.pop();
        myRanges.push(new Range(range1.start1, range1.end1 + count2, range1.start2, range1.end2 + count2));
        continue;
      }

      // merge chunks right [A]A[B] -> A[AB]
      if (equalBackward === count1) {
        myRanges.pop();
        myRanges.pop();
        myRanges.push(new Range(range2.start1 - count1, range2.end1, range2.start2 - count1, range2.end2));
        continue;
      }

      const touchSide = Side.fromLeft(range1.end1 === range2.start1);

      const shift = this.getShift(touchSide, equalForward, equalBackward, range1, range2);
      if (shift !== 0) {
        myRanges.pop();
        myRanges.pop();
        myRanges.push(new Range(range1.start1, range1.end1 + shift, range1.start2, range1.end2 + shift));
        myRanges.push(new Range(range2.start1 + shift, range2.end1, range2.start2 + shift, range2.end2));
      }
      return;
    }
  }

  // 0 - do nothing
  // >0 - shift forward
  // <0 - shift backward
  protected abstract getShift(touchSide: Side, equalForward: number, equalBackward: number,
                              range1: Range, range2: Range): number;
}

//
// Implementations
//

/*
 * 1. Minimise amount of chunks
 *      good: "AX[AB]" - "[AB]"
 *      bad: "[A]XA[B]" - "[A][B]"
 *
 * 2. Minimise amount of modified 'sentences', where sentence is a sequence of words, that are not separated by whitespace
 *      good: "[AX] [AZ]" - "[AX] AY [AZ]"
 *      bad: "[AX A][Z]" - "[AX A]Y A[Z]"
 *      ex: "1.0.123 1.0.155" vs "1.0.123 1.0.134 1.0.155"
 */
export class WordChunkOptimizer extends ChunkOptimizer<InlineChunk> {
  private readonly myText1: string;
  private readonly myText2: string;

  constructor(words1: readonly InlineChunk[], words2: readonly InlineChunk[], text1: string, text2: string, changes: FairDiffIterable) {
    super(words1, words2, changes);
    this.myText1 = text1;
    this.myText2 = text2;
  }

  protected getShift(touchSide: Side, equalForward: number, equalBackward: number, range1: Range, range2: Range): number {
    const touchWords = touchSide.selectNotNull(this.myData1, this.myData2);
    const touchText = touchSide.select(this.myText1, this.myText2);
    const touchStart = touchSide.select(range2.start1, range2.start2);

    // check if chunks are already separated by whitespaces
    if (isSeparatedWithWhitespace(touchText, touchWords[touchStart - 1], touchWords[touchStart])) return 0;

    // shift chunks left [X]A Y[A ZA] -> [XA] YA [ZA]
    //                   [X][A ZA] -> [XA] [ZA]
    const leftShift = findSequenceEdgeShift(touchText, touchWords, touchStart, equalForward, true);
    if (leftShift > 0) return leftShift;

    // shift chunks right [AX A]Y A[Z] -> [AX] AY [AZ]
    //                    [AX A][Z] -> [AX] [AZ]
    const rightShift = findSequenceEdgeShift(touchText, touchWords, touchStart - 1, equalBackward, false);
    if (rightShift > 0) return -rightShift;

    // nothing to do
    return 0;
  }
}

function findSequenceEdgeShift(text: string, words: readonly InlineChunk[], offset: number, count: number,
                               leftToRight: boolean): number {
  for (let i = 0; i < count; i++) {
    let word1: InlineChunk;
    let word2: InlineChunk;
    if (leftToRight) {
      word1 = words[offset + i];
      word2 = words[offset + i + 1];
    }
    else {
      word1 = words[offset - i - 1];
      word2 = words[offset - i];
    }
    if (isSeparatedWithWhitespace(text, word1, word2)) return i + 1;
  }
  return -1;
}

function isSeparatedWithWhitespace(text: string, word1: InlineChunk, word2: InlineChunk): boolean {
  if (word1 instanceof NewlineChunk || word2 instanceof NewlineChunk) return true;

  const offset1 = word1.offset2;
  const offset2 = word2.offset1;

  for (let i = offset1; i < offset2; i++) {
    if (isSpaceEnterOrTab(text.charCodeAt(i))) return true;
  }
  return false;
}

/*
 * 1. Minimise amount of chunks
 *      good: "AX[AB]" - "[AB]"
 *      bad: "[A]XA[B]" - "[A][B]"
 *
 * 2. Prefer insertions/deletions, that are bounded by empty(or 'unimportant') line
 *      good: "ABooYZ [ABuuYZ ]ABzzYZ" - "ABooYZ []ABzzYZ"
 *      bad: "ABooYZ AB[uuYZ AB]zzYZ" - "ABooYZ AB[]zzYZ"
 */
export class LineChunkOptimizer extends ChunkOptimizer<Line> {
  constructor(lines1: readonly Line[], lines2: readonly Line[], changes: FairDiffIterable) {
    super(lines1, lines2, changes);
  }

  protected getShift(touchSide: Side, equalForward: number, equalBackward: number, range1: Range, range2: Range): number {
    let shift: number | null;
    const threshold = getUnimportantLineCharCount();

    shift = this.getUnchangedBoundaryShift(touchSide, equalForward, equalBackward, range1, range2, 0);
    if (shift !== null) return shift;

    shift = this.getChangedBoundaryShift(touchSide, equalForward, equalBackward, range1, range2, 0);
    if (shift !== null) return shift;

    shift = this.getUnchangedBoundaryShift(touchSide, equalForward, equalBackward, range1, range2, threshold);
    if (shift !== null) return shift;

    shift = this.getChangedBoundaryShift(touchSide, equalForward, equalBackward, range1, range2, threshold);
    if (shift !== null) return shift;

    return 0;
  }

  /**
   * search for an empty line boundary in unchanged lines
   * ie: we want insertion/deletion to go right before/after of an empty line
   */
  private getUnchangedBoundaryShift(touchSide: Side,
                                    equalForward: number, equalBackward: number,
                                    range1: Range, range2: Range,
                                    threshold: number): number | null {
    const touchLines = touchSide.selectNotNull(this.myData1, this.myData2);
    const touchStart = touchSide.select(range2.start1, range2.start2);

    const shiftForward = findNextUnimportantLine(touchLines, touchStart, equalForward + 1, threshold);
    const shiftBackward = findPrevUnimportantLine(touchLines, touchStart - 1, equalBackward + 1, threshold);

    return getShift(shiftForward, shiftBackward);
  }

  /**
   * search for an empty line boundary in changed lines
   * ie: we want insertion/deletion to start/end with an empty line
   */
  private getChangedBoundaryShift(touchSide: Side,
                                  equalForward: number, equalBackward: number,
                                  range1: Range, range2: Range,
                                  threshold: number): number | null {
    const nonTouchSide = touchSide.other();
    const nonTouchLines = nonTouchSide.selectNotNull(this.myData1, this.myData2);
    const changeStart = nonTouchSide.select(range1.end1, range1.end2);
    const changeEnd = nonTouchSide.select(range2.start1, range2.start2);

    const shiftForward = findNextUnimportantLine(nonTouchLines, changeStart, equalForward + 1, threshold);
    const shiftBackward = findPrevUnimportantLine(nonTouchLines, changeEnd - 1, equalBackward + 1, threshold);

    return getShift(shiftForward, shiftBackward);
  }
}

function findNextUnimportantLine(lines: readonly Line[], offset: number, count: number, threshold: number): number {
  for (let i = 0; i < count; i++) {
    if (lines[offset + i].nonSpaceChars <= threshold) return i;
  }
  return -1;
}

function findPrevUnimportantLine(lines: readonly Line[], offset: number, count: number, threshold: number): number {
  for (let i = 0; i < count; i++) {
    if (lines[offset - i].nonSpaceChars <= threshold) return i;
  }
  return -1;
}

function getShift(shiftForward: number, shiftBackward: number): number | null {
  if (shiftForward === -1 && shiftBackward === -1) return null;
  if (shiftForward === 0 || shiftBackward === 0) return 0;

  return shiftForward !== -1 ? shiftForward : -shiftBackward;
}
