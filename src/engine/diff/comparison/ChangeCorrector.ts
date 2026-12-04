// Ported from platform/util/diff/src/com/intellij/diff/comparison/ChangeCorrector.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).

import { IntPair } from '../../util/IntPair.ts';
import * as ByCharRt from './ByCharRt.ts';
import type { CodePointsOffsets } from './ByCharRt.ts';
import type { Line } from './ByLineRt.ts';
import { ChangeBuilder, diff, fair } from './iterables/DiffIterableUtil.ts';
import type { FairDiffIterable } from './iterables/DiffIterable.ts';
import { expand } from './TrimUtil.ts';

/*
 * Base class for two-step diff algorithms.
 * Given matching between some sub-sequences of base sequences - build matching on whole base sequences
 */
abstract class ChangeCorrector {
  private readonly myLength1: number;
  private readonly myLength2: number;
  private readonly myChanges: FairDiffIterable;

  protected readonly myBuilder: ChangeBuilder;

  constructor(length1: number, length2: number, changes: FairDiffIterable) {
    this.myLength1 = length1;
    this.myLength2 = length2;
    this.myChanges = changes;
    this.myBuilder = new ChangeBuilder(length1, length2);
  }

  build(): FairDiffIterable {
    this.execute();
    return fair(this.myBuilder.finish());
  }

  protected execute(): void {
    let last1 = 0;
    let last2 = 0;

    for (const ch of this.myChanges.iterateUnchanged()) {
      const count = ch.end1 - ch.start1;
      for (let i = 0; i < count; i++) {
        const range1 = this.getOriginalRange1(ch.start1 + i);
        const range2 = this.getOriginalRange2(ch.start2 + i);

        const start1 = range1.first;
        const start2 = range2.first;
        const end1 = range1.second;
        const end2 = range2.second;

        this.matchGap(last1, start1, last2, start2);
        this.myBuilder.markEqual(start1, start2, end1, end2);

        last1 = end1;
        last2 = end2;
      }
    }
    this.matchGap(last1, this.myLength1, last2, this.myLength2);
  }

  // match elements in range [start1 - end1) -> [start2 - end2)
  protected abstract matchGap(start1: number, end1: number, start2: number, end2: number): void;

  protected abstract getOriginalRange1(index: number): IntPair;

  protected abstract getOriginalRange2(index: number): IntPair;
}

//
// Implementations
//

export class DefaultCharChangeCorrector extends ChangeCorrector {
  private readonly myCodePoints1: CodePointsOffsets;
  private readonly myCodePoints2: CodePointsOffsets;
  private readonly myText1: string;
  private readonly myText2: string;

  constructor(codePoints1: CodePointsOffsets, codePoints2: CodePointsOffsets, text1: string, text2: string, changes: FairDiffIterable) {
    super(text1.length, text2.length, changes);
    this.myCodePoints1 = codePoints1;
    this.myCodePoints2 = codePoints2;
    this.myText1 = text1;
    this.myText2 = text2;
  }

  protected matchGap(start1: number, end1: number, start2: number, end2: number): void {
    const inner1 = this.myText1.substring(start1, end1);
    const inner2 = this.myText2.substring(start2, end2);
    const innerChanges = ByCharRt.compare(inner1, inner2);

    for (const chunk of innerChanges.iterateUnchanged()) {
      this.myBuilder.markEqual(start1 + chunk.start1, start2 + chunk.start2, chunk.end1 - chunk.start1);
    }
  }

  protected getOriginalRange1(index: number): IntPair {
    const startOffset = this.myCodePoints1.charOffset(index);
    const endOffset = this.myCodePoints1.charOffsetAfter(index);
    return new IntPair(startOffset, endOffset);
  }

  protected getOriginalRange2(index: number): IntPair {
    const startOffset = this.myCodePoints2.charOffset(index);
    const endOffset = this.myCodePoints2.charOffsetAfter(index);
    return new IntPair(startOffset, endOffset);
  }
}

export class SmartLineChangeCorrector extends ChangeCorrector {
  private readonly myIndexes1: Int32Array;
  private readonly myIndexes2: Int32Array;
  private readonly myLines1: readonly Line[];
  private readonly myLines2: readonly Line[];

  constructor(indexes1: Int32Array, indexes2: Int32Array, lines1: readonly Line[], lines2: readonly Line[], changes: FairDiffIterable) {
    super(lines1.length, lines2.length, changes);
    this.myIndexes1 = indexes1;
    this.myIndexes2 = indexes2;
    this.myLines1 = lines1;
    this.myLines2 = lines2;
  }

  protected matchGap(start1: number, end1: number, start2: number, end2: number): void {
    const expanded = expand(this.myLines1, this.myLines2, start1, start2, end1, end2);

    const inner1 = this.myLines1.slice(expanded.start1, expanded.end1);
    const inner2 = this.myLines2.slice(expanded.start2, expanded.end2);
    const innerChanges = diff(inner1, inner2);

    this.myBuilder.markEqual(start1, start2, expanded.start1, expanded.start2);

    for (const chunk of innerChanges.iterateUnchanged()) {
      this.myBuilder.markEqual(expanded.start1 + chunk.start1, expanded.start2 + chunk.start2, chunk.end1 - chunk.start1);
    }

    this.myBuilder.markEqual(expanded.end1, expanded.end2, end1, end2);
  }

  protected getOriginalRange1(index: number): IntPair {
    const offset = this.myIndexes1[index];
    return new IntPair(offset, offset + 1);
  }

  protected getOriginalRange2(index: number): IntPair {
    const offset = this.myIndexes2[index];
    return new IntPair(offset, offset + 1);
  }
}
