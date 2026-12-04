// Public API of the text comparison engine: a TypeScript port of IntelliJ IDEA's comparison engine
// (platform/util/diff and ComparisonManagerImpl, tag idea/261.25134.95, Apache-2.0).
//
// compareTexts() runs the pipeline of IntelliJ's side-by-side viewer, see
// platform/diff-impl/src/com/intellij/diff/tools/util/text/TwosideTextDiffProviderBase.java and
// SimpleTextDiffProvider.java, with HighlightPolicy.java / IgnorePolicy.java
// (platform/diff-impl/src/com/intellij/diff/tools/util/base).

import * as ComparisonManagerImpl from './diff/comparison/ComparisonManagerImpl.ts';
import type { ComparisonPolicy, InnerFragmentsPolicy } from './diff/comparison/ComparisonPolicy.ts';
import { LineOffsetsImpl } from './diff/tools/util/text/LineOffsets.ts';

export type IgnorePolicy = 'DEFAULT' | 'TRIM_WHITESPACES' | 'IGNORE_WHITESPACES' | 'IGNORE_WHITESPACES_CHUNKS';
export type HighlightPolicy = 'BY_LINE' | 'BY_WORD' | 'BY_WORD_SPLIT' | 'BY_CHAR';

/** Offsets are relative to the line fragment's start offsets, as in IntelliJ. */
export interface InnerFragment {
  startOffset1: number;
  endOffset1: number;
  startOffset2: number;
  endOffset2: number;
}

export interface LineFragment {
  startLine1: number;
  endLine1: number;
  startLine2: number;
  endLine2: number;
  startOffset1: number;
  endOffset1: number;
  startOffset2: number;
  endOffset2: number;
  /** null - no inner similarities were found (the whole fragment is changed); [] - the sides differ only in ignored whitespace. */
  innerFragments: InnerFragment[] | null;
}

/** Thrown where IntelliJ throws DiffTooBigException out of compareLines. */
export { DiffTooBigException as DiffTooBigError } from './diff/comparison/DiffTooBigException.ts';

/** IgnorePolicy.getComparisonPolicy() */
function getComparisonPolicy(ignore: IgnorePolicy): ComparisonPolicy {
  switch (ignore) {
    case 'DEFAULT':
      return 'DEFAULT';
    case 'TRIM_WHITESPACES':
      return 'TRIM_WHITESPACES';
    case 'IGNORE_WHITESPACES':
    case 'IGNORE_WHITESPACES_CHUNKS':
      return 'IGNORE_WHITESPACES';
  }
}

/** HighlightPolicy.getFragmentsPolicy() */
function getFragmentsPolicy(highlight: HighlightPolicy): InnerFragmentsPolicy {
  switch (highlight) {
    case 'BY_WORD':
    case 'BY_WORD_SPLIT':
      return 'WORDS';
    case 'BY_CHAR':
      return 'CHARS';
    case 'BY_LINE':
      return 'NONE';
  }
}

/**
 * Texts must already use \n line separators.
 * Throws DiffTooBigError where IntelliJ throws DiffTooBigException out of compareLines.
 */
export function compareTexts(text1: string, text2: string, ignore: IgnorePolicy, highlight: HighlightPolicy): LineFragment[] {
  const policy = getComparisonPolicy(ignore);
  const fragmentsPolicy = getFragmentsPolicy(highlight);

  const lineOffsets1 = LineOffsetsImpl.create(text1);
  const lineOffsets2 = LineOffsetsImpl.create(text2);

  let fragments = ComparisonManagerImpl.compareLines(text1, text2, lineOffsets1, lineOffsets2, policy);
  if (fragmentsPolicy !== 'NONE') {
    fragments = ComparisonManagerImpl.createInnerFragments(fragments, text1, text2, policy, fragmentsPolicy);
  }

  const squash = highlight !== 'BY_WORD_SPLIT'; // highlightPolicy.isShouldSquash() && ignorePolicy.isShouldSquash()
  const trim = ignore === 'IGNORE_WHITESPACES_CHUNKS'; // ignorePolicy.isShouldTrimChunks()
  const processed = ComparisonManagerImpl.processBlocks(fragments, text1, text2, policy, squash, trim);

  return processed.map(fragment => ({
    startLine1: fragment.startLine1,
    endLine1: fragment.endLine1,
    startLine2: fragment.startLine2,
    endLine2: fragment.endLine2,
    startOffset1: fragment.startOffset1,
    endOffset1: fragment.endOffset1,
    startOffset2: fragment.startOffset2,
    endOffset2: fragment.endOffset2,
    innerFragments: fragment.innerFragments === null ? null : fragment.innerFragments.map(inner => ({
      startOffset1: inner.startOffset1,
      endOffset1: inner.endOffset1,
      startOffset2: inner.startOffset2,
      endOffset2: inner.endOffset2,
    })),
  }));
}
