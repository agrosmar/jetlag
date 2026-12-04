// Ported from platform/util/diff/src/com/intellij/diff/comparison/TrimUtil.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).
//
// Kotlin overloads the same names for List and CharSequence arguments; TypeScript cannot, so the
// List variants keep the Kotlin name (expand, expandForward, expandBackward) and the two-text variants
// that take a Range got a "Range" suffix (trimRange, expandWhitespacesRange).
// Not ported (not used by the two-side text comparison pipeline): the three-side (MergeRange) variants,
// the CharSequence expand/expandForward/expandBackward variants, trimExpand/trimExpandRange and
// trim(text, start, end).

import type { Equatable } from '../util/Enumerator.ts';
import { Range } from '../util/Range.ts';
import {
  isAlphabetic, isBmpCodePoint, isDecimalDigit, isHiraganaScript, isIdeographic, isJavaneseScript, isKatakanaScript, isThaiScript,
} from './CharacterUtils.ts';
import { isEqualTexts } from './ComparisonUtil.ts';

/** Kotlin: `isPunctuation(c: Char)` and `isPunctuation(b: Int)`. */
export function isPunctuation(b: number): boolean {
  if (b === 95) return false; // exclude '_'
  return b >= 33 && b <= 47 || // !"#$%&'()*+,-./
         b >= 58 && b <= 64 || // :;<=>?@
         b >= 91 && b <= 96 || // [\]^_`
         b >= 123 && b <= 126;  // {|}~
}

export function isAlpha(c: number): boolean {
  if (isWhiteSpaceCodePoint(c)) return false;
  return !isPunctuation(c);
}

export function isWhiteSpaceCodePoint(c: number): boolean {
  return c < 128 && isSpaceEnterOrTab(c);
}

export function isContinuousScript(c: number): boolean {
  if (c < 128) return false;
  if (isDecimalDigit(c)) return false;

  if (!isBmpCodePoint(c)) return true;

  if (isIdeographic(c)) return true;
  if (!isAlphabetic(c)) return true;

  return isHiraganaScript(c) ||
         isKatakanaScript(c) ||
         isThaiScript(c) ||
         isJavaneseScript(c);
}

export function trimStart(text: string, start: number, end: number): number {
  while (start < end) {
    if (!isSpaceEnterOrTab(text.charCodeAt(start))) break;
    start++;
  }
  return start;
}

export function trimEnd(text: string, start: number, end: number): number {
  while (start < end) {
    if (!isSpaceEnterOrTab(text.charCodeAt(end - 1))) break;
    end--;
  }
  return end;
}

/** Kotlin: `trim(text1, text2, start1, start2, end1, end2): Range`. */
export function trim(text1: string, text2: string,
                     start1: number, start2: number, end1: number, end2: number): Range {
  start1 = trimStart(text1, start1, end1);
  end1 = trimEnd(text1, start1, end1);
  start2 = trimStart(text2, start2, end2);
  end2 = trimEnd(text2, start2, end2);

  return new Range(start1, end1, start2, end2);
}

/** Kotlin: `expand(text1: List<*>, text2: List<*>, start1, start2, end1, end2): Range`. */
export function expand(text1: readonly Equatable[], text2: readonly Equatable[],
                       start1: number, start2: number, end1: number, end2: number): Range {
  const count1 = expandForward(text1, text2, start1, start2, end1, end2);
  start1 += count1;
  start2 += count1;

  const count2 = expandBackward(text1, text2, start1, start2, end1, end2);
  end1 -= count2;
  end2 -= count2;

  return new Range(start1, end1, start2, end2);
}

/** Kotlin: `expandForward(text1: List<*>, text2: List<*>, start1, start2, end1, end2): Int`. */
export function expandForward(text1: readonly Equatable[], text2: readonly Equatable[],
                              start1: number, start2: number, end1: number, end2: number): number {
  const oldStart1 = start1;
  while (start1 < end1 && start2 < end2) {
    if (text1[start1].key !== text2[start2].key) break;
    start1++;
    start2++;
  }

  return start1 - oldStart1;
}

/** Kotlin: `expandBackward(text1: List<*>, text2: List<*>, start1, start2, end1, end2): Int`. */
export function expandBackward(text1: readonly Equatable[], text2: readonly Equatable[],
                               start1: number, start2: number, end1: number, end2: number): number {
  const oldEnd1 = end1;
  while (start1 < end1 && start2 < end2) {
    if (text1[end1 - 1].key !== text2[end2 - 1].key) break;
    end1--;
    end2--;
  }

  return oldEnd1 - end1;
}

/** Kotlin: `expandWhitespaces(text1, text2, start1, start2, end1, end2): Range`. */
export function expandWhitespaces(text1: string, text2: string,
                                  start1: number, start2: number, end1: number, end2: number): Range {
  const count1 = expandWhitespacesForward(text1, text2, start1, start2, end1, end2);
  start1 += count1;
  start2 += count1;

  const count2 = expandWhitespacesBackward(text1, text2, start1, start2, end1, end2);
  end1 -= count2;
  end2 -= count2;

  return new Range(start1, end1, start2, end2);
}

export function expandWhitespacesForward(text1: string, text2: string,
                                         start1: number, start2: number, end1: number, end2: number): number {
  const oldStart1 = start1;
  while (start1 < end1 && start2 < end2) {
    const c1 = text1.charCodeAt(start1);
    if (c1 !== text2.charCodeAt(start2)) break;
    if (!isSpaceEnterOrTab(c1)) break;
    start1++;
    start2++;
  }

  return start1 - oldStart1;
}

export function expandWhitespacesBackward(text1: string, text2: string,
                                          start1: number, start2: number, end1: number, end2: number): number {
  const oldEnd1 = end1;
  while (start1 < end1 && start2 < end2) {
    const c1 = text1.charCodeAt(end1 - 1);
    if (c1 !== text2.charCodeAt(end2 - 1)) break;
    if (!isSpaceEnterOrTab(c1)) break;
    end1--;
    end2--;
  }

  return oldEnd1 - end1;
}

/** Kotlin: `trim(text1, text2, range: Range): Range`. */
export function trimRange(text1: string, text2: string, range: Range): Range {
  return trim(text1, text2, range.start1, range.start2, range.end1, range.end2);
}

/** Kotlin: `expandWhitespaces(text1, text2, range: Range): Range`. */
export function expandWhitespacesRange(text1: string, text2: string, range: Range): Range {
  return expandWhitespaces(text1, text2, range.start1, range.start2, range.end1, range.end2);
}

/** Kotlin: `isEquals(text1, text2, range: Range): Boolean`. */
export function isEquals(text1: string, text2: string, range: Range): boolean {
  const sequence1 = text1.substring(range.start1, range.end1);
  const sequence2 = text2.substring(range.start2, range.end2);
  return isEqualTexts(sequence1, sequence2, 'DEFAULT');
}

export function isEqualsIgnoreWhitespaces(text1: string, text2: string, range: Range): boolean {
  const sequence1 = text1.substring(range.start1, range.end1);
  const sequence2 = text2.substring(range.start2, range.end2);
  return isEqualTexts(sequence1, sequence2, 'IGNORE_WHITESPACES');
}

// from Strings.isWhiteSpace
/** Kotlin: `Char.isSpaceEnterOrTab()`; takes the UTF-16 code unit. */
export function isSpaceEnterOrTab(c: number): boolean {
  return c === 10 || c === 9 || c === 32;
}
