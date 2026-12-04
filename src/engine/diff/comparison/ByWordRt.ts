// Ported from platform/util/diff/src/com/intellij/diff/comparison/ByWordRt.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).
// Not ported: the three-side compare with its Merge*Corrector classes, compareWordsFirst with LineUplifter
// (only reachable with the registry flag diff.by.word.deprioritize.line.differences, off by default).

import { check, IllegalStateException } from '../../util/Preconditions.ts';
import type { DiffFragment } from '../fragments/DiffFragment.ts';
import { DiffFragmentImpl } from '../fragments/DiffFragment.ts';
import type { Equatable } from '../util/Enumerator.ts';
import { Range } from '../util/Range.ts';
import * as ByCharRt from './ByCharRt.ts';
import { WordChunkOptimizer } from './ChunkOptimizer.ts';
import { charCount, codePointAt } from './CharacterUtils.ts';
import type { ComparisonPolicy } from './ComparisonPolicy.ts';
import { SubiterableDiffIterable } from './iterables/ChangeDiffIterableBase.ts';
import * as DiffIterableUtil from './iterables/DiffIterableUtil.ts';
import type { DiffIterable, FairDiffIterable } from './iterables/DiffIterable.ts';
import { LineFragmentSplitter } from './LineFragmentSplitter.ts';
import type { WordBlock } from './LineFragmentSplitter.ts';
import {
  expandWhitespacesBackward, expandWhitespacesForward, expandWhitespacesRange, isAlpha, isContinuousScript, isEquals,
  isEqualsIgnoreWhitespaces, isSpaceEnterOrTab, trimEnd, trimRange, trimStart,
} from './TrimUtil.ts';

/** Kotlin: `compare(text1, text2, policy, indicator): List<DiffFragment>`. */
export function compare(text1: string, text2: string, policy: ComparisonPolicy): DiffFragment[] {
  const words1 = getInlineChunks(text1);
  const words2 = getInlineChunks(text2);

  return compareWords(text1, words1, text2, words2, policy);
}

/** Kotlin: `compare(text1, words1, text2, words2, policy, indicator): List<DiffFragment>`. */
export function compareWords(text1: string, words1: readonly InlineChunk[],
                             text2: string, words2: readonly InlineChunk[],
                             policy: ComparisonPolicy): DiffFragment[] {
  let wordChanges = DiffIterableUtil.diff(words1, words2);
  wordChanges = optimizeWordChunks(text1, text2, words1, words2, wordChanges);

  const delimitersIterable = matchAdjustmentDelimiters(text1, text2, words1, words2, wordChanges, 0, 0);
  const iterable = matchAdjustmentWhitespaces(text1, text2, delimitersIterable, policy);

  return convertIntoDiffFragments(iterable);
}

export function compareAndSplit(text1: string, text2: string, policy: ComparisonPolicy): LineBlock[] {
  const words1 = getInlineChunks(text1);
  const words2 = getInlineChunks(text2);

  let wordChanges = DiffIterableUtil.diff(words1, words2);
  wordChanges = optimizeWordChunks(text1, text2, words1, words2, wordChanges);

  const wordBlocks = new LineFragmentSplitter(text1, text2, words1, words2, wordChanges).run();

  const subIterables = collectWordBlockSubIterables(wordChanges, wordBlocks);

  const lineBlocks: LineBlock[] = [];
  for (let i = 0; i < wordBlocks.length; i++) {
    const block = wordBlocks[i];
    const offsets = block.offsets;
    const words = block.words;

    const subtext1 = text1.substring(offsets.start1, offsets.end1);
    const subtext2 = text2.substring(offsets.start2, offsets.end2);

    const subwords1 = words1.slice(words.start1, words.end1);
    const subwords2 = words2.slice(words.start2, words.end2);

    const subiterable = subIterables[i];

    const delimitersIterable = matchAdjustmentDelimiters(subtext1, subtext2, subwords1, subwords2, subiterable,
                                                         offsets.start1, offsets.start2);
    const iterable = matchAdjustmentWhitespaces(subtext1, subtext2, delimitersIterable, policy);

    const fragments = convertIntoDiffFragments(iterable);

    const newlines1 = countNewlines(subwords1);
    const newlines2 = countNewlines(subwords2);

    lineBlocks.push(new LineBlock(fragments, offsets, newlines1, newlines2));
  }

  return lineBlocks;
}

function collectWordBlockSubIterables(wordChanges: FairDiffIterable, wordBlocks: readonly WordBlock[]): FairDiffIterable[] {
  const changed: Range[] = [];
  for (const range of wordChanges.iterateChanges()) {
    changed.push(range);
  }

  let index = 0;

  const subIterables: FairDiffIterable[] = [];
  for (const block of wordBlocks) {
    const words = block.words;

    while (index < changed.length) {
      const range = changed[index];
      if (range.end1 < words.start1 || range.end2 < words.start2) {
        index++;
        continue;
      }

      break;
    }

    subIterables.push(DiffIterableUtil.fair(new SubiterableDiffIterable(changed, words.start1, words.end1, words.start2, words.end2, index)));
  }
  return subIterables;
}

//
// Impl
//

function optimizeWordChunks(text1: string, text2: string,
                            words1: readonly InlineChunk[], words2: readonly InlineChunk[],
                            iterable: FairDiffIterable): FairDiffIterable {
  return new WordChunkOptimizer(words1, words2, text1, text2, iterable).build();
}

function matchAdjustmentDelimiters(text1: string, text2: string,
                                   words1: readonly InlineChunk[], words2: readonly InlineChunk[],
                                   changes: FairDiffIterable,
                                   startShift1: number, startShift2: number): FairDiffIterable {
  return new AdjustmentPunctuationMatcher(text1, text2, words1, words2, startShift1, startShift2, changes).build();
}

function matchAdjustmentWhitespaces(text1: string, text2: string,
                                    iterable: FairDiffIterable,
                                    policy: ComparisonPolicy): DiffIterable {
  switch (policy) {
    case 'DEFAULT': {
      return new DefaultCorrector(iterable, text1, text2).build();
    }
    case 'TRIM_WHITESPACES': {
      const defaultIterable = new DefaultCorrector(iterable, text1, text2).build();
      return new TrimSpacesCorrector(defaultIterable, text1, text2).build();
    }
    case 'IGNORE_WHITESPACES': {
      return new IgnoreSpacesCorrector(iterable, text1, text2).build();
    }
  }
}

export function convertIntoDiffFragments(changes: DiffIterable): DiffFragment[] {
  const fragments: DiffFragment[] = [];
  for (const ch of changes.iterateChanges()) {
    fragments.push(new DiffFragmentImpl(ch.start1, ch.end1, ch.start2, ch.end2));
  }
  return fragments;
}

/*
 * Compare one char sequence with two others (as if they were a single sequence)
 *
 * Return two DiffIterable: (0, len1) - (0, len21) and (0, len1) - (0, len22)
 */
function comparePunctuation2Side(text1: string, text21: string, text22: string): [FairDiffIterable, FairDiffIterable] {
  const text2 = text21 + text22; // MergingCharSequence(text21, text22)
  const changes = ByCharRt.comparePunctuation(text1, text2);

  const ranges = splitIterable2Side(changes, text21.length);

  const iterable1 = DiffIterableUtil.fair(DiffIterableUtil.createUnchanged(ranges[0], text1.length, text21.length));
  const iterable2 = DiffIterableUtil.fair(DiffIterableUtil.createUnchanged(ranges[1], text1.length, text22.length));
  return [iterable1, iterable2];
}

function splitIterable2Side(changes: FairDiffIterable, offset: number): [Range[], Range[]] {
  const ranges1: Range[] = [];
  const ranges2: Range[] = [];
  for (const ch of changes.iterateUnchanged()) {
    if (ch.end2 <= offset) {
      ranges1.push(new Range(ch.start1, ch.end1, ch.start2, ch.end2));
    }
    else if (ch.start2 >= offset) {
      ranges2.push(new Range(ch.start1, ch.end1, ch.start2 - offset, ch.end2 - offset));
    }
    else {
      const len2 = offset - ch.start2;
      ranges1.push(new Range(ch.start1, ch.start1 + len2, ch.start2, offset));
      ranges2.push(new Range(ch.start1 + len2, ch.end1, 0, ch.end2 - offset));
    }
  }
  return [ranges1, ranges2];
}

export function isWordChunk(chunk: InlineChunk): boolean {
  return chunk instanceof WordChunk;
}

function isLeadingTrailingSpace(text: string, start: number): boolean {
  return isLeadingSpace(text, start) || isTrailingSpace(text, start);
}

function isLeadingSpace(text: string, start: number): boolean {
  if (start < 0) return false;
  if (start === text.length) return false;
  if (!isSpaceEnterOrTab(text.charCodeAt(start))) return false;

  start--;
  while (start >= 0) {
    const c = text.charCodeAt(start);
    if (c === 10 /* '\n' */) return true;
    if (!isSpaceEnterOrTab(c)) return false;
    start--;
  }
  return true;
}

function isTrailingSpace(text: string, end: number): boolean {
  if (end < 0) return false;
  if (end === text.length) return false;
  if (!isSpaceEnterOrTab(text.charCodeAt(end))) return false;

  while (end < text.length) {
    const c = text.charCodeAt(end);
    if (c === 10 /* '\n' */) return true;
    if (!isSpaceEnterOrTab(c)) return false;
    end++;
  }
  return true;
}

//
// Misc
//

function countNewlines(words: readonly InlineChunk[]): number {
  let count = 0;
  for (const word of words) {
    if (word instanceof NewlineChunk) count++;
  }
  return count;
}

export function getInlineChunks(text: string): InlineChunk[] {
  const chunks: InlineChunk[] = [];

  const len = text.length;
  let offset = 0;

  let wordStart = -1;
  // Kotlin also accumulates `wordHash = wordHash * 31 + ch` here; it is only used by WordChunk.equals/hashCode,
  // which the `key` (the word text) replaces.

  while (offset < len) {
    const ch = codePointAt(text, offset);
    const chCount = charCount(ch);

    const alpha = isAlpha(ch);
    const isWordPart = alpha && !isContinuousScript(ch);

    if (isWordPart) {
      if (wordStart === -1) {
        wordStart = offset;
      }
    }
    else {
      if (wordStart !== -1) {
        chunks.push(new WordChunk(text, wordStart, offset));
        wordStart = -1;
      }

      if (alpha) { // continuous script
        chunks.push(new WordChunk(text, offset, offset + chCount));
      }
      else if (ch === 10 /* '\n' */) {
        chunks.push(new NewlineChunk(offset));
      }
    }

    offset += chCount;
  }

  if (wordStart !== -1) {
    chunks.push(new WordChunk(text, wordStart, len));
  }

  return chunks;
}

//
// Punctuation matching
//

/*
 * sample: "[ X { A ! B } Y ]" "( X ... Y )" will lead to comparison of 3 groups of separators
 *      "["  vs "(",
 *      "{" + "}" vs "..."
 *      "]"  vs ")"
 */
class AdjustmentPunctuationMatcher {
  private readonly text1: string;
  private readonly text2: string;
  private readonly words1: readonly InlineChunk[];
  private readonly words2: readonly InlineChunk[];
  private readonly startShift1: number;
  private readonly startShift2: number;
  private readonly changes: FairDiffIterable;

  private readonly len1: number;
  private readonly len2: number;

  private readonly builder: DiffIterableUtil.ChangeBuilder;

  private lastStart1 = 0;
  private lastStart2 = 0;
  private lastEnd1 = 0;
  private lastEnd2 = 0;

  constructor(text1: string, text2: string,
              words1: readonly InlineChunk[], words2: readonly InlineChunk[],
              startShift1: number, startShift2: number,
              changes: FairDiffIterable) {
    this.text1 = text1;
    this.text2 = text2;
    this.words1 = words1;
    this.words2 = words2;
    this.startShift1 = startShift1;
    this.startShift2 = startShift2;
    this.changes = changes;
    this.len1 = text1.length;
    this.len2 = text2.length;
    this.builder = new DiffIterableUtil.ChangeBuilder(this.len1, this.len2);
  }

  build(): FairDiffIterable {
    this.execute();
    return DiffIterableUtil.fair(this.builder.finish());
  }

  private execute(): void {
    this.clearLastRange();

    this.matchForwardIndex(-1, -1);

    for (const ch of this.changes.iterateUnchanged()) {
      const count = ch.end1 - ch.start1;
      for (let i = 0; i < count; i++) {
        const index1 = ch.start1 + i;
        const index2 = ch.start2 + i;

        const start1 = this.getStartOffset1(index1);
        const start2 = this.getStartOffset2(index2);
        const end1 = this.getEndOffset1(index1);
        const end2 = this.getEndOffset2(index2);

        this.matchBackwardIndex(index1, index2);

        this.builder.markEqual(start1, start2, end1, end2);

        this.matchForwardIndex(index1, index2);
      }
    }

    this.matchBackwardIndex(this.words1.length, this.words2.length);
  }

  private clearLastRange(): void {
    this.lastStart1 = -1;
    this.lastStart2 = -1;
    this.lastEnd1 = -1;
    this.lastEnd2 = -1;
  }

  /** Kotlin: `matchBackward(index1: Int, index2: Int)`. */
  private matchBackwardIndex(index1: number, index2: number): void {
    const start1 = index1 === 0 ? 0 : this.getEndOffset1(index1 - 1);
    const start2 = index2 === 0 ? 0 : this.getEndOffset2(index2 - 1);
    const end1 = index1 === this.words1.length ? this.len1 : this.getStartOffset1(index1);
    const end2 = index2 === this.words2.length ? this.len2 : this.getStartOffset2(index2);

    this.matchBackward(start1, start2, end1, end2);
    this.clearLastRange();
  }

  /** Kotlin: `matchForward(index1: Int, index2: Int)`. */
  private matchForwardIndex(index1: number, index2: number): void {
    const start1 = index1 === -1 ? 0 : this.getEndOffset1(index1);
    const start2 = index2 === -1 ? 0 : this.getEndOffset2(index2);
    const end1 = index1 + 1 === this.words1.length ? this.len1 : this.getStartOffset1(index1 + 1);
    const end2 = index2 + 1 === this.words2.length ? this.len2 : this.getStartOffset2(index2 + 1);

    this.matchForward(start1, start2, end1, end2);
  }

  private matchForward(start1: number, start2: number, end1: number, end2: number): void {
    check(this.lastStart1 === -1 && this.lastStart2 === -1 && this.lastEnd1 === -1 && this.lastEnd2 === -1);

    this.lastStart1 = start1;
    this.lastStart2 = start2;
    this.lastEnd1 = end1;
    this.lastEnd2 = end2;
  }

  private matchBackward(start1: number, start2: number, end1: number, end2: number): void {
    check(this.lastStart1 !== -1 && this.lastStart2 !== -1 && this.lastEnd1 !== -1 && this.lastEnd2 !== -1);

    if (this.lastStart1 === start1 && this.lastStart2 === start2) { // pair of adjustment matched words, match gap between ("A B" - "A B")
      check(this.lastEnd1 === end1 && this.lastEnd2 === end2);

      this.matchRange(start1, start2, end1, end2);
      return;
    }
    if (this.lastStart1 < start1 && this.lastStart2 < start2) { // pair of matched words, with few unmatched ones between ("A X B" - "A Y B")
      check(this.lastEnd1 <= start1 && this.lastEnd2 <= start2);

      this.matchRange(this.lastStart1, this.lastStart2, this.lastEnd1, this.lastEnd2);
      this.matchRange(start1, start2, end1, end2);
      return;
    }

    // one side adjustment, and other has non-matched words between ("A B" - "A Y B")
    this.matchComplexRange(this.lastStart1, this.lastStart2, this.lastEnd1, this.lastEnd2, start1, start2, end1, end2);
  }

  private matchRange(start1: number, start2: number, end1: number, end2: number): void {
    if (start1 === end1 && start2 === end2) return;

    const sequence1 = this.text1.substring(start1, end1);
    const sequence2 = this.text2.substring(start2, end2);

    const changes: DiffIterable = ByCharRt.comparePunctuation(sequence1, sequence2);

    for (const ch of changes.iterateUnchanged()) {
      this.builder.markEqual(start1 + ch.start1, start2 + ch.start2, start1 + ch.end1, start2 + ch.end2);
    }
  }

  private matchComplexRange(start11: number, start12: number, end11: number, end12: number,
                            start21: number, start22: number, end21: number, end22: number): void {
    if (start11 === start21 && end11 === end21) {
      this.matchComplexRangeLeft(start11, end11, start12, end12, start22, end22);
    }
    else if (start12 === start22 && end12 === end22) {
      this.matchComplexRangeRight(start12, end12, start11, end11, start21, end21);
    }
    else {
      throw new IllegalStateException();
    }
  }

  private matchComplexRangeLeft(start1: number, end1: number, start12: number, end12: number, start22: number, end22: number): void {
    const sequence1 = this.text1.substring(start1, end1);
    const sequence21 = this.text2.substring(start12, end12);
    const sequence22 = this.text2.substring(start22, end22);

    const changes = comparePunctuation2Side(sequence1, sequence21, sequence22);

    for (const ch of changes[0].iterateUnchanged()) {
      this.builder.markEqual(start1 + ch.start1, start12 + ch.start2, start1 + ch.end1, start12 + ch.end2);
    }
    for (const ch of changes[1].iterateUnchanged()) {
      this.builder.markEqual(start1 + ch.start1, start22 + ch.start2, start1 + ch.end1, start22 + ch.end2);
    }
  }

  private matchComplexRangeRight(start2: number, end2: number, start11: number, end11: number, start21: number, end21: number): void {
    const sequence11 = this.text1.substring(start11, end11);
    const sequence12 = this.text1.substring(start21, end21);
    const sequence2 = this.text2.substring(start2, end2);

    const changes = comparePunctuation2Side(sequence2, sequence11, sequence12);

    // Mirrored ch.*1 and ch.*2 as we use "compare2Side" that works with 2 right sides, while we have 2 left here
    for (const ch of changes[0].iterateUnchanged()) {
      this.builder.markEqual(start11 + ch.start2, start2 + ch.start1, start11 + ch.end2, start2 + ch.end1);
    }
    for (const ch of changes[1].iterateUnchanged()) {
      this.builder.markEqual(start21 + ch.start2, start2 + ch.start1, start21 + ch.end2, start2 + ch.end1);
    }
  }

  private getStartOffset1(index: number): number {
    return this.words1[index].offset1 - this.startShift1;
  }

  private getStartOffset2(index: number): number {
    return this.words2[index].offset1 - this.startShift2;
  }

  private getEndOffset1(index: number): number {
    return this.words1[index].offset2 - this.startShift1;
  }

  private getEndOffset2(index: number): number {
    return this.words2[index].offset2 - this.startShift2;
  }
}

//
// Whitespaces matching
//

class DefaultCorrector {
  private readonly iterable: DiffIterable;
  private readonly text1: string;
  private readonly text2: string;

  private readonly changes: Range[] = [];

  constructor(iterable: DiffIterable, text1: string, text2: string) {
    this.iterable = iterable;
    this.text1 = text1;
    this.text2 = text2;
  }

  build(): DiffIterable {
    for (const range of this.iterable.iterateChanges()) {
      const endCut = expandWhitespacesBackward(this.text1, this.text2,
                                               range.start1, range.start2,
                                               range.end1, range.end2);
      const startCut = expandWhitespacesForward(this.text1, this.text2,
                                                range.start1, range.start2,
                                                range.end1 - endCut, range.end2 - endCut);

      const expand = new Range(range.start1 + startCut, range.end1 - endCut, range.start2 + startCut, range.end2 - endCut);

      if (!expand.isEmpty) {
        this.changes.push(expand);
      }
    }

    return DiffIterableUtil.create(this.changes, this.text1.length, this.text2.length);
  }
}

class IgnoreSpacesCorrector {
  private readonly iterable: DiffIterable;
  private readonly text1: string;
  private readonly text2: string;

  private readonly changes: Range[] = [];

  constructor(iterable: DiffIterable, text1: string, text2: string) {
    this.iterable = iterable;
    this.text1 = text1;
    this.text2 = text2;
  }

  build(): DiffIterable {
    for (const range of this.iterable.iterateChanges()) {
      // match spaces if we can, ignore them if we can't
      const expanded = expandWhitespacesRange(this.text1, this.text2, range);
      const trimmed = trimRange(this.text1, this.text2, expanded);

      if (!trimmed.isEmpty &&
          !isEqualsIgnoreWhitespaces(this.text1, this.text2, trimmed)) {
        this.changes.push(trimmed);
      }
    }

    return DiffIterableUtil.create(this.changes, this.text1.length, this.text2.length);
  }
}

export class TrimSpacesCorrector {
  private readonly iterable: DiffIterable;
  private readonly text1: string;
  private readonly text2: string;

  private readonly changes: Range[] = [];

  constructor(iterable: DiffIterable, text1: string, text2: string) {
    this.iterable = iterable;
    this.text1 = text1;
    this.text2 = text2;
  }

  build(): DiffIterable {
    const text1 = this.text1;
    const text2 = this.text2;
    for (const range of this.iterable.iterateChanges()) {
      let start1 = range.start1;
      let start2 = range.start2;
      let end1 = range.end1;
      let end2 = range.end2;

      if (isLeadingTrailingSpace(text1, start1)) {
        start1 = trimStart(text1, start1, end1);
      }
      if (isLeadingTrailingSpace(text1, end1 - 1)) {
        end1 = trimEnd(text1, start1, end1);
      }
      if (isLeadingTrailingSpace(text2, start2)) {
        start2 = trimStart(text2, start2, end2);
      }
      if (isLeadingTrailingSpace(text2, end2 - 1)) {
        end2 = trimEnd(text2, start2, end2);
      }

      const trimmed = new Range(start1, end1, start2, end2);

      if (!trimmed.isEmpty &&
          !isEquals(text1, text2, trimmed)) {
        this.changes.push(trimmed);
      }
    }

    return DiffIterableUtil.create(this.changes, text1.length, text2.length);
  }
}

//
// Helpers
//

export interface InlineChunk extends Equatable {
  readonly offset1: number;

  readonly offset2: number;
}

export class WordChunk implements InlineChunk {
  private readonly text: string;
  readonly offset1: number;
  readonly offset2: number;

  /**
   * Replaces `hash` + equals(): Kotlin compares the code point hash and then the content, both are
   * functions of the content alone, so two words are equal exactly when their text is.
   * A word never contains '\n', so it never equals a NewlineChunk.
   */
  readonly key: string;

  constructor(text: string, offset1: number, offset2: number) {
    this.text = text;
    this.offset1 = offset1;
    this.offset2 = offset2;
    this.key = text.substring(offset1, offset2);
  }

  get content(): string {
    return this.text.substring(this.offset1, this.offset2);
  }
}

export class NewlineChunk implements InlineChunk {
  readonly offset1: number;

  /** All NewlineChunks are equal to each other (Kotlin: equals() compares the class only). */
  readonly key = '\n';

  constructor(offset1: number) {
    this.offset1 = offset1;
  }

  get offset2(): number {
    return this.offset1 + 1;
  }
}

export class LineBlock {
  readonly fragments: readonly DiffFragment[];
  readonly offsets: Range;
  readonly newlines1: number;
  readonly newlines2: number;

  constructor(fragments: readonly DiffFragment[], offsets: Range, newlines1: number, newlines2: number) {
    this.fragments = fragments;
    this.offsets = offsets;
    this.newlines1 = newlines1;
    this.newlines2 = newlines2;
  }
}
