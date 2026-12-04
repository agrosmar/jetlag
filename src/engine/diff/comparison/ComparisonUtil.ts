// Ported from platform/util/diff/src/com/intellij/diff/comparison/ComparisonUtil.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).
//
// ComparisonUtil.hashCode(text, policy) is replaced by getKey(text, policy): the Kotlin code only uses the
// hash together with isEquals() as the equals()/hashCode() pair of ByLineRt.Line, and
// `getKey(a, p) === getKey(b, p)` is true exactly when `isEquals(a, b, p)` is.

import { DiffConfig } from '../../util/diff/DiffConfig.ts';
import { equalsIgnoreWhitespaces, equalsTrimWhitespaces as lineEqualsTrimWhitespaces, trimWhitespace } from '../../util/text/StringsKmp.ts';
import type { ComparisonPolicy } from './ComparisonPolicy.ts';

export function isEquals(text1: string | null, text2: string | null, policy: ComparisonPolicy): boolean {
  if (text1 === text2) return true;
  if (text1 === null || text2 === null) return false;

  switch (policy) {
    case 'DEFAULT':
      return false; // equalsByContents: strings with equal contents are already `===`
    case 'TRIM_WHITESPACES':
      return lineEqualsTrimWhitespaces(text1, text2);
    case 'IGNORE_WHITESPACES':
      return equalsIgnoreWhitespaces(text1, text2);
  }
}

const WHITESPACES = /[ \t\n]+/g;

/** Replacement for `ComparisonUtil.hashCode(text, policy)`, see the header. */
export function getKey(text: string, policy: ComparisonPolicy): string {
  switch (policy) {
    case 'DEFAULT':
      return text;
    case 'TRIM_WHITESPACES':
      return trimWhitespace(text);
    case 'IGNORE_WHITESPACES':
      return text.replace(WHITESPACES, '');
  }
}

export function isEqualTexts(text1: string, text2: string, policy: ComparisonPolicy): boolean {
  switch (policy) {
    case 'DEFAULT':
      return text1 === text2;
    case 'TRIM_WHITESPACES':
      return equalsTrimWhitespaces(text1, text2);
    case 'IGNORE_WHITESPACES':
      return equalsIgnoreWhitespaces(text1, text2);
  }
}

/**
 * Method is different from [Strings.equalsTrimWhitespaces].
 *
 * Here, leading/trailing whitespaces for *inner* lines will be ignored as well.
 * Ex: "\nXY\n" and "\n XY \n" strings are equal, "\nXY\n" and "\nX Y\n" strings are different.
 */
export function equalsTrimWhitespaces(s1: string, s2: string): boolean {
  let index1 = 0;
  let index2 = 0;

  while (true) {
    let lastLine1 = false;
    let lastLine2 = false;

    let end1 = s1.indexOf('\n', index1) + 1;
    let end2 = s2.indexOf('\n', index2) + 1;
    if (end1 === 0) {
      end1 = s1.length;
      lastLine1 = true;
    }
    if (end2 === 0) {
      end2 = s2.length;
      lastLine2 = true;
    }
    if (lastLine1 !== lastLine2) return false;

    const line1 = s1.substring(index1, end1);
    const line2 = s2.substring(index2, end2);
    if (!lineEqualsTrimWhitespaces(line1, line2)) return false;

    index1 = end1;
    index2 = end2;
    if (lastLine1) return true;
  }
}

export function getUnimportantLineCharCount(): number {
  return DiffConfig.UNIMPORTANT_LINE_CHAR_COUNT;
}
