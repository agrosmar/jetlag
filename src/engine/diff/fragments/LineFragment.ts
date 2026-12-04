// Ported from platform/util/diff/src/com/intellij/diff/fragments/LineFragment.kt and LineFragmentImpl.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).

import { require } from '../../util/Preconditions.ts';
import type { DiffFragment } from './DiffFragment.ts';

/**
 * Modified part of the text
 *
 * Offset ranges cover whole line, including '\n' at the end. But '\n' can be absent for the last line.
 */
export interface LineFragment extends DiffFragment {
  readonly startLine1: number;
  readonly endLine1: number;
  readonly startLine2: number;
  readonly endLine2: number;

  /**
   * High-granularity changes inside line fragment (ex: detected by ByWord)
   * Offsets of inner changes are relative to the start of LineFragment.
   *
   * null - no inner similarities was found
   */
  readonly innerFragments: readonly DiffFragment[] | null;
}

export class LineFragmentImpl implements LineFragment {
  readonly startLine1: number;
  readonly endLine1: number;
  readonly startLine2: number;
  readonly endLine2: number;
  readonly startOffset1: number;
  readonly endOffset1: number;
  readonly startOffset2: number;
  readonly endOffset2: number;
  readonly innerFragments: readonly DiffFragment[] | null;

  constructor(startLine1: number, endLine1: number, startLine2: number, endLine2: number,
              startOffset1: number, endOffset1: number, startOffset2: number, endOffset2: number,
              innerFragments: readonly DiffFragment[] | null = null) {
    this.startLine1 = startLine1;
    this.endLine1 = endLine1;
    this.startLine2 = startLine2;
    this.endLine2 = endLine2;
    this.startOffset1 = startOffset1;
    this.endOffset1 = endOffset1;
    this.startOffset2 = startOffset2;
    this.endOffset2 = endOffset2;
    this.innerFragments = dropWholeChangedFragments(innerFragments, endOffset1 - startOffset1, endOffset2 - startOffset2);

    require(startLine1 !== endLine1 || startLine2 !== endLine2, 'LineFragmentImpl should not be empty: ' + this.toString());
    require(startLine1 <= endLine1 &&
            startLine2 <= endLine2 &&
            startOffset1 <= endOffset1 &&
            startOffset2 <= endOffset2,
            'LineFragmentImpl is invalid: ' + this.toString());
  }

  /** Kotlin: `constructor(fragment: LineFragment, fragments: List<DiffFragment>?)`. */
  static withInnerFragments(fragment: LineFragment, fragments: readonly DiffFragment[] | null): LineFragmentImpl {
    return new LineFragmentImpl(fragment.startLine1, fragment.endLine1,
                                fragment.startLine2, fragment.endLine2,
                                fragment.startOffset1, fragment.endOffset1,
                                fragment.startOffset2, fragment.endOffset2,
                                fragments);
  }

  toString(): string {
    return `LineFragmentImpl: Lines [${this.startLine1}, ${this.endLine1}) - [${this.startLine2}, ${this.endLine2}); ` +
           `Offsets [${this.startOffset1}, ${this.endOffset1}) - [${this.startOffset2}, ${this.endOffset2}); ` +
           `Inner ${this.innerFragments?.length}`;
  }
}

function dropWholeChangedFragments(fragments: readonly DiffFragment[] | null, length1: number, length2: number): readonly DiffFragment[] | null {
  if (fragments !== null && fragments.length === 1) {
    const diffFragment = fragments[0];
    if (diffFragment.startOffset1 === 0 &&
        diffFragment.startOffset2 === 0 &&
        diffFragment.endOffset1 === length1 &&
        diffFragment.endOffset2 === length2) {
      return null;
    }
  }
  return fragments;
}
