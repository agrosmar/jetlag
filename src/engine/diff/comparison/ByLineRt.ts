// Ported from platform/util/diff/src/com/intellij/diff/comparison/ByLineRt.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).
// Not ported: the three-side compare/merge and convertIntoMergeLineFragments.

import { check } from '../../util/Preconditions.ts';
import type { Equatable } from '../util/Enumerator.ts';
import { Range } from '../util/Range.ts';
import { SmartLineChangeCorrector } from './ChangeCorrector.ts';
import { LineChunkOptimizer } from './ChunkOptimizer.ts';
import type { ComparisonPolicy } from './ComparisonPolicy.ts';
import * as ComparisonUtil from './ComparisonUtil.ts';
import * as DiffIterableUtil from './iterables/DiffIterableUtil.ts';
import { ExpandChangeBuilder } from './iterables/DiffIterableUtil.ts';
import type { FairDiffIterable } from './iterables/DiffIterable.ts';
import { expand, isSpaceEnterOrTab } from './TrimUtil.ts';

export function compare(lines1: readonly string[], lines2: readonly string[], policy: ComparisonPolicy): FairDiffIterable {
  return doCompare(getLines(lines1, policy), getLines(lines2, policy), policy);
}

//
// Impl
//

export function doCompare(lines1: readonly Line[], lines2: readonly Line[], policy: ComparisonPolicy): FairDiffIterable {
  if (policy === 'IGNORE_WHITESPACES') {
    let changes = compareSmart(lines1, lines2);
    changes = optimizeLineChunks(lines1, lines2, changes);
    return expandRanges(lines1, lines2, changes);
  }
  else {
    const iwLines1 = convertMode(lines1, 'IGNORE_WHITESPACES');
    const iwLines2 = convertMode(lines2, 'IGNORE_WHITESPACES');

    let iwChanges = compareSmart(iwLines1, iwLines2);
    iwChanges = optimizeLineChunks(lines1, lines2, iwChanges);
    return correctChangesSecondStep(lines1, lines2, iwChanges);
  }
}

function correctChangesSecondStep(lines1: readonly Line[], lines2: readonly Line[], changes: FairDiffIterable): FairDiffIterable {
  /*
   * We want to fix invalid matching here:
   *
   * .{        ..{
   * ..{   vs  ...{
   * ...{
   *
   * first step will return matching (0,2)-(0,2). And we should adjust it to (1,3)-(0,2)
   *
   *
   * From the other hand, we don't want to reduce number of IW-matched lines.
   *
   * .{         ...{
   * ..{    vs  ..{
   * ...{       .{
   *
   * first step will return (0,3)-(0,3) and 'correcting' it to (0,1)-(2,3) is wrong (and it will break ByWord highlighting).
   *
   *
   * Idea:
   * 1. lines are matched at first step and equal -> match them
   * 2. lines are not matched at first step -> do not match them
   * 3. lines are matched at first step and not equal ->
   *   a. find all IW-equal lines in the same unmatched block
   *   b. find a maximum matching between them, maximising amount of equal pairs in it
   *   c. match equal lines using result of the previous step
   */

  const builder = new ExpandChangeBuilder(lines1, lines2);

  let sample: string | null = null;
  let last1 = 0;
  let last2 = 0;

  const run = (): void => {
    for (const range of changes.iterateUnchanged()) {
      const count = range.end1 - range.start1;
      for (let i = 0; i < count; i++) {
        const index1 = range.start1 + i;
        const index2 = range.start2 + i;
        const line1 = lines1[index1];
        const line2 = lines2[index2];

        if (!ComparisonUtil.isEquals(sample, line1.content, 'IGNORE_WHITESPACES')) {
          if (line1.equals(line2)) {
            flush(index1, index2);
            builder.markEqual(index1, index2);
          }
          else {
            flush(index1, index2);
            sample = line1.content;
          }
        }
      }
    }
    flush(changes.length1, changes.length2);
  };

  const flush = (line1: number, line2: number): void => {
    if (sample === null) return;

    const start1 = Math.max(last1, builder.index1);
    const start2 = Math.max(last2, builder.index2);

    const subLines1: number[] = [];
    const subLines2: number[] = [];
    for (let i = start1; i < line1; i++) {
      if (ComparisonUtil.isEquals(sample, lines1[i].content, 'IGNORE_WHITESPACES')) {
        subLines1.push(i);
        last1 = i + 1;
      }
    }
    for (let i = start2; i < line2; i++) {
      if (ComparisonUtil.isEquals(sample, lines2[i].content, 'IGNORE_WHITESPACES')) {
        subLines2.push(i);
        last2 = i + 1;
      }
    }

    check(subLines1.length > 0 && subLines2.length > 0);
    alignExactMatching(subLines1, subLines2);

    sample = null;
  };

  const alignExactMatching = (subLines1: readonly number[], subLines2: readonly number[]): void => {
    const n = Math.max(subLines1.length, subLines2.length);
    const skipAligning = n > 10 || // we use brute-force algorithm (C_n_k). This will limit search space by ~250 cases.
                         subLines1.length === subLines2.length; // nothing to do

    if (skipAligning) {
      const count = Math.min(subLines1.length, subLines2.length);
      for (let i = 0; i < count; i++) {
        const index1 = subLines1[i];
        const index2 = subLines2[i];
        if (lines1[index1].equals(lines2[index2])) {
          builder.markEqual(index1, index2);
        }
      }
      return;
    }

    if (subLines1.length < subLines2.length) {
      const matching = getBestMatchingAlignment(subLines1, subLines2, lines1, lines2);
      for (let i = 0; i < subLines1.length; i++) {
        const index1 = subLines1[i];
        const index2 = subLines2[matching[i]];
        if (lines1[index1].equals(lines2[index2])) {
          builder.markEqual(index1, index2);
        }
      }
    }
    else {
      const matching = getBestMatchingAlignment(subLines2, subLines1, lines2, lines1);
      for (let i = 0; i < subLines2.length; i++) {
        const index1 = subLines1[matching[i]];
        const index2 = subLines2[i];
        if (lines1[index1].equals(lines2[index2])) {
          builder.markEqual(index1, index2);
        }
      }
    }
  };

  run();

  return DiffIterableUtil.fair(builder.finish());
}

function getBestMatchingAlignment(subLines1: readonly number[], subLines2: readonly number[],
                                  lines1: readonly Line[], lines2: readonly Line[]): Int32Array {
  check(subLines1.length < subLines2.length);
  const size = subLines1.length;

  const comb = new Int32Array(size);
  const best = new Int32Array(size);
  for (let i = 0; i < size; i++) {
    best[i] = i;
  }

  // find a combination with maximum weight (maximum number of equal lines)
  let bestWeight = 0;

  const combinations = (start: number, n: number, k: number): void => {
    if (k === size) {
      processCombination();
      return;
    }

    for (let i = start; i <= n; i++) {
      comb[k] = i;
      combinations(i + 1, n, k + 1);
    }
  };

  const processCombination = (): void => {
    let weight = 0;
    for (let i = 0; i < size; i++) {
      const index1 = subLines1[i];
      const index2 = subLines2[comb[i]];
      if (lines1[index1].equals(lines2[index2])) weight++;
    }

    if (weight > bestWeight) {
      bestWeight = weight;
      best.set(comb);
    }
  };

  combinations(0, subLines2.length - 1, 0);

  return best;
}

function optimizeLineChunks(lines1: readonly Line[], lines2: readonly Line[], iterable: FairDiffIterable): FairDiffIterable {
  return new LineChunkOptimizer(lines1, lines2, iterable).build();
}

/*
 * Compare lines in two steps:
 *  - compare ignoring "unimportant" lines
 *  - correct changes (compare all lines gaps between matched chunks)
 */
function compareSmart(lines1: readonly Line[], lines2: readonly Line[]): FairDiffIterable {
  const threshold = ComparisonUtil.getUnimportantLineCharCount();
  if (threshold === 0) return DiffIterableUtil.diff(lines1, lines2);

  const bigLines1 = getBigLines(lines1, threshold);
  const bigLines2 = getBigLines(lines2, threshold);

  const changes = DiffIterableUtil.diff(bigLines1[0], bigLines2[0]);
  return new SmartLineChangeCorrector(bigLines1[1], bigLines2[1], lines1, lines2, changes).build();
}

function getBigLines(lines: readonly Line[], threshold: number): [Line[], Int32Array] {
  const bigLines: Line[] = [];
  const indexes = new Int32Array(lines.length);
  let size = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.nonSpaceChars > threshold) {
      bigLines.push(line);
      indexes[size++] = i;
    }
  }
  return [bigLines, indexes.slice(0, size)];
}

function expandRanges(lines1: readonly Line[], lines2: readonly Line[], iterable: FairDiffIterable): FairDiffIterable {
  const changes: Range[] = [];

  for (const ch of iterable.iterateChanges()) {
    const expanded = expand(lines1, lines2, ch.start1, ch.start2, ch.end1, ch.end2);
    if (!expanded.isEmpty) changes.push(expanded);
  }

  return DiffIterableUtil.fair(DiffIterableUtil.create(changes, lines1.length, lines2.length));
}

//
// Lines
//

function getLines(text: readonly string[], policy: ComparisonPolicy): Line[] {
  return text.map(line => new Line(line, policy));
}

function convertMode(original: readonly Line[], policy: ComparisonPolicy): Line[] {
  const result: Line[] = [];
  for (const line of original) {
    const newLine = line.policy !== policy
      ? new Line(line.content, policy)
      : line;
    result.push(newLine);
  }
  return result;
}

export class Line implements Equatable {
  readonly content: string;
  readonly policy: ComparisonPolicy;

  /**
   * Replaces `hash` + equals(): Kotlin compares `ComparisonUtil.hashCode(content, policy)` and then
   * `ComparisonUtil.isEquals(content, other.content, policy)`; the key is equal exactly in those cases.
   */
  readonly key: string;

  readonly nonSpaceChars: number;

  constructor(content: string, policy: ComparisonPolicy) {
    this.content = content;
    this.policy = policy;
    this.key = ComparisonUtil.getKey(content, policy);
    this.nonSpaceChars = countNonSpaceChars(content);
  }

  equals(other: Line): boolean {
    if (this === other) return true;
    check(this.policy === other.policy);

    return this.key === other.key;
  }
}

function countNonSpaceChars(text: string): number {
  let nonSpace = 0;

  const len = text.length;
  let offset = 0;

  while (offset < len) {
    const c = text.charCodeAt(offset);
    if (!isSpaceEnterOrTab(c)) nonSpace++;
    offset++;
  }

  return nonSpace;
}
