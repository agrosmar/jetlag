// Ported from platform/util/diff/src/com/intellij/diff/comparison/ByCharRt.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).

import { check } from '../../util/Preconditions.ts';
import { Range } from '../util/Range.ts';
import { TrimSpacesCorrector } from './ByWordRt.ts';
import { DefaultCharChangeCorrector } from './ChangeCorrector.ts';
import { charCount, codePointAt } from './CharacterUtils.ts';
import { ChangeBuilder, create, diff, fair, iterateAll } from './iterables/DiffIterableUtil.ts';
import type { DiffIterable, FairDiffIterable } from './iterables/DiffIterable.ts';
import { expandWhitespacesForward, isPunctuation, isWhiteSpaceCodePoint } from './TrimUtil.ts';

export function compare(text1: string, text2: string): FairDiffIterable {
  const codePoints1 = getAllCodePoints(text1);
  const codePoints2 = getAllCodePoints(text2);

  const iterable = diff(codePoints1, codePoints2);

  let offset1 = 0;
  let offset2 = 0;
  const builder = new ChangeBuilder(text1.length, text2.length);
  for (const pair of iterateAll(iterable)) {
    const range = pair[0];
    const equals = pair[1];

    const end1 = offset1 + countChars(codePoints1, range.start1, range.end1);
    const end2 = offset2 + countChars(codePoints2, range.start2, range.end2);

    if (equals) {
      builder.markEqual(offset1, offset2, end1, end2);
    }

    offset1 = end1;
    offset2 = end2;
  }
  check(offset1 === text1.length);
  check(offset2 === text2.length);

  return fair(builder.finish());
}

export function compareTwoStep(text1: string, text2: string): FairDiffIterable {
  const codePoints1 = getNonSpaceCodePoints(text1);
  const codePoints2 = getNonSpaceCodePoints(text2);

  const nonSpaceChanges = diff(codePoints1.codePoints, codePoints2.codePoints);
  return matchAdjustmentSpaces(codePoints1, codePoints2, text1, text2, nonSpaceChanges);
}

export function compareTrimWhitespaces(text1: string, text2: string): DiffIterable {
  const iterable = compareTwoStep(text1, text2);
  return new TrimSpacesCorrector(iterable, text1, text2).build();
}

export function compareIgnoreWhitespaces(text1: string, text2: string): DiffIterable {
  const codePoints1 = getNonSpaceCodePoints(text1);
  const codePoints2 = getNonSpaceCodePoints(text2);

  const changes = diff(codePoints1.codePoints, codePoints2.codePoints);
  return matchAdjustmentSpacesIW(codePoints1, codePoints2, text1, text2, changes);
}

/*
 * Compare punctuation chars only, all other characters are left unmatched
 */
export function comparePunctuation(text1: string, text2: string): FairDiffIterable {
  const chars1 = getPunctuationChars(text1);
  const chars2 = getPunctuationChars(text2);

  const nonSpaceChanges = diff(chars1.codePoints, chars2.codePoints);
  return transferPunctuation(chars1, chars2, text1, text2, nonSpaceChanges);
}

//
// Impl
//

function transferPunctuation(chars1: CodePointsOffsets, chars2: CodePointsOffsets,
                             text1: string, text2: string,
                             changes: FairDiffIterable): FairDiffIterable {
  const builder = new ChangeBuilder(text1.length, text2.length);

  for (const range of changes.iterateUnchanged()) {
    const count = range.end1 - range.start1;
    for (let i = 0; i < count; i++) {
      // Punctuation code points are always 1 char
      const offset1 = chars1.offsets[range.start1 + i];
      const offset2 = chars2.offsets[range.start2 + i];
      builder.markEqual(offset1, offset2);
    }
  }

  return fair(builder.finish());
}

/*
 * Given DiffIterable on non-space characters, convert it into DiffIterable on original texts.
 *
 * Idea: run fair diff on all gaps between matched characters
 * (inside these pairs could met non-space characters, but they will be unique and can't be matched)
 */
function matchAdjustmentSpaces(codePoints1: CodePointsOffsets, codePoints2: CodePointsOffsets,
                               text1: string, text2: string,
                               changes: FairDiffIterable): FairDiffIterable {
  return new DefaultCharChangeCorrector(codePoints1, codePoints2, text1, text2, changes).build();
}

/*
 * Given DiffIterable on non-whitespace characters, convert it into DiffIterable on original texts.
 *
 * matched characters: matched non-space characters + all adjustment whitespaces
 */
function matchAdjustmentSpacesIW(codePoints1: CodePointsOffsets, codePoints2: CodePointsOffsets,
                                 text1: string, text2: string,
                                 changes: FairDiffIterable): DiffIterable {
  const ranges: Range[] = [];

  for (const ch of changes.iterateChanges()) {
    let startOffset1: number;
    let endOffset1: number;
    if (ch.start1 === ch.end1) {
      endOffset1 = expandForwardW(codePoints1, codePoints2, text1, text2, ch, true);
      startOffset1 = endOffset1;
    }
    else {
      startOffset1 = codePoints1.charOffset(ch.start1);
      endOffset1 = codePoints1.charOffsetAfter(ch.end1 - 1);
    }

    let startOffset2: number;
    let endOffset2: number;
    if (ch.start2 === ch.end2) {
      endOffset2 = expandForwardW(codePoints1, codePoints2, text1, text2, ch, false);
      startOffset2 = endOffset2;
    }
    else {
      startOffset2 = codePoints2.charOffset(ch.start2);
      endOffset2 = codePoints2.charOffsetAfter(ch.end2 - 1);
    }

    ranges.push(new Range(startOffset1, endOffset1, startOffset2, endOffset2));
  }
  return create(ranges, text1.length, text2.length);
}

/*
 * we need it to correct place of insertion/deletion: we want to match whitespaces, if we can to
 *
 * sample: "x y" -> "x zy", space should be matched instead of being ignored.
 */
function expandForwardW(codePoints1: CodePointsOffsets, codePoints2: CodePointsOffsets,
                        text1: string, text2: string,
                        ch: Range, left: boolean): number {
  const offset1 = ch.start1 === 0 ? 0 : codePoints1.charOffsetAfter(ch.start1 - 1);
  const offset2 = ch.start2 === 0 ? 0 : codePoints2.charOffsetAfter(ch.start2 - 1);

  const start = left ? offset1 : offset2;

  return start + expandWhitespacesForward(text1, text2, offset1, offset2, text1.length, text2.length);
}

//
// Misc
//

function getAllCodePoints(text: string): Int32Array {
  const list = new Int32Array(text.length);
  let size = 0;

  const len = text.length;
  let offset = 0;

  while (offset < len) {
    const ch = codePointAt(text, offset);
    const chCount = charCount(ch);

    list[size++] = ch;

    offset += chCount;
  }

  return list.slice(0, size);
}

function getNonSpaceCodePoints(text: string): CodePointsOffsets {
  const codePoints = new Int32Array(text.length);
  const offsets = new Int32Array(text.length);
  let size = 0;

  const len = text.length;
  let offset = 0;

  while (offset < len) {
    const ch = codePointAt(text, offset);
    const chCount = charCount(ch);

    if (!isWhiteSpaceCodePoint(ch)) {
      codePoints[size] = ch;
      offsets[size] = offset;
      size++;
    }

    offset += chCount;
  }

  return new CodePointsOffsets(codePoints.slice(0, size), offsets.slice(0, size));
}

function getPunctuationChars(text: string): CodePointsOffsets {
  const codePoints = new Int32Array(text.length);
  const offsets = new Int32Array(text.length);
  let size = 0;

  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (isPunctuation(c)) {
      codePoints[size] = c;
      offsets[size] = i;
      size++;
    }
  }

  return new CodePointsOffsets(codePoints.slice(0, size), offsets.slice(0, size));
}

function countChars(codePoints: Int32Array, start: number, end: number): number {
  let count = 0;
  for (let i = start; i < end; i++) {
    count += charCount(codePoints[i]);
  }
  return count;
}

export class CodePointsOffsets {
  readonly codePoints: Int32Array;
  readonly offsets: Int32Array;

  constructor(codePoints: Int32Array, offsets: Int32Array) {
    this.codePoints = codePoints;
    this.offsets = offsets;
  }

  charOffset(index: number): number {
    return this.offsets[index];
  }

  charOffsetAfter(index: number): number {
    return this.offsets[index] + charCount(this.codePoints[index]);
  }
}
