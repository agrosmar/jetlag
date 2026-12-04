// Ported from platform/diff-impl/src/com/intellij/diff/comparison/ComparisonManagerImpl.java
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).
//
// Ported: compareLines (LineOffsets variant), createInnerFragments (both), createInnerWordFragments,
// createInnerCharFragments, doCompareChars, convertIntoLineFragments, createLineFragment, getOffsets,
// squash, processBlocks, processAdjoining (both), doSquash, isAdjoining, isAdjoiningInner,
// extractInnerFragments, getLineContents.
// Not ported: compareLinesWordFirst (registry flag diff.by.word.deprioritize.line.differences is off by
// default), the three-side/merge methods and the ignored-ranges methods.
// The thin wrappers ByLine/ByWord (diff-impl) only add the ProgressIndicator, they are called through
// ByLineRt/ByWordRt directly. Java `assert` statements are not ported (assertions are disabled at runtime).

import { DiffConfig } from '../../util/diff/DiffConfig.ts';
import { IntPair } from '../../util/IntPair.ts';
import { IllegalArgumentException } from '../../util/Preconditions.ts';
import type { DiffFragment } from '../fragments/DiffFragment.ts';
import { DiffFragmentImpl } from '../fragments/DiffFragment.ts';
import type { LineFragment } from '../fragments/LineFragment.ts';
import { LineFragmentImpl } from '../fragments/LineFragment.ts';
import type { LineOffsets } from '../tools/util/text/LineOffsets.ts';
import { Range } from '../util/Range.ts';
import * as ByCharRt from './ByCharRt.ts';
import * as ByLineRt from './ByLineRt.ts';
import * as ByWordRt from './ByWordRt.ts';
import type { ComparisonPolicy, InnerFragmentsPolicy } from './ComparisonPolicy.ts';
import * as ComparisonUtil from './ComparisonUtil.ts';
import { DiffTooBigException } from './DiffTooBigException.ts';
import type { DiffIterable } from './iterables/DiffIterable.ts';

/** @throws DiffTooBigException */
export function compareLines(text1: string, text2: string,
                             lineOffsets1: LineOffsets, lineOffsets2: LineOffsets,
                             policy: ComparisonPolicy): LineFragment[] {
  const boundaryRange = new Range(0, lineOffsets1.lineCount,
                                  0, lineOffsets2.lineCount);
  return compareLinesInRange(boundaryRange, text1, text2, lineOffsets1, lineOffsets2, policy);
}

/** Java: `compareLines(Range boundaryRange, text1, text2, lineOffsets1, lineOffsets2, policy, indicator)`. */
export function compareLinesInRange(boundaryRange: Range,
                                    text1: string, text2: string,
                                    lineOffsets1: LineOffsets, lineOffsets2: LineOffsets,
                                    policy: ComparisonPolicy): LineFragment[] {
  const lineTexts1 = getLineContents(boundaryRange.start1, boundaryRange.end1, text1, lineOffsets1);
  const lineTexts2 = getLineContents(boundaryRange.start2, boundaryRange.end2, text2, lineOffsets2);

  const iterable = ByLineRt.compare(lineTexts1, lineTexts2, policy);
  return convertIntoLineFragments(boundaryRange, lineOffsets1, lineOffsets2, iterable);
}

/** Java: `createInnerFragments(List<LineFragment> lineFragments, text1, text2, policy, fragmentsPolicy, indicator)`. */
export function createInnerFragments(lineFragments: readonly LineFragment[],
                                     text1: string, text2: string,
                                     policy: ComparisonPolicy,
                                     fragmentsPolicy: InnerFragmentsPolicy): LineFragment[] {
  const result: LineFragment[] = [];

  let tooBigChunksCount = 0;
  for (const fragment of lineFragments) {
    try {
      // Do not try to build fine blocks after few fails
      const tryComputeDifferences = tooBigChunksCount < DiffConfig.MAX_BAD_LINES;
      const inner = createInnerFragmentsForLine(fragment, text1, text2, policy, fragmentsPolicy, tryComputeDifferences);
      for (const f of inner) result.push(f);
    }
    catch (e) {
      if (!(e instanceof DiffTooBigException)) throw e;
      result.push(fragment);
      tooBigChunksCount++;
    }
  }

  return result;
}

/** Java: `createInnerFragments(LineFragment fragment, text1, text2, policy, fragmentsPolicy, indicator, tryComputeDifferences)`. */
function createInnerFragmentsForLine(fragment: LineFragment,
                                     text1: string, text2: string,
                                     policy: ComparisonPolicy,
                                     fragmentsPolicy: InnerFragmentsPolicy,
                                     tryComputeDifferences: boolean): LineFragment[] {
  if (fragmentsPolicy === 'NONE') {
    return [fragment];
  }

  const subSequence1 = text1.substring(fragment.startOffset1, fragment.endOffset1);
  const subSequence2 = text2.substring(fragment.startOffset2, fragment.endOffset2);

  if (fragment.startLine1 === fragment.endLine1 ||
      fragment.startLine2 === fragment.endLine2) { // Insertion / Deletion
    if (ComparisonUtil.isEqualTexts(subSequence1, subSequence2, policy)) {
      return [LineFragmentImpl.withInnerFragments(fragment, [])];
    }
    else {
      return [fragment];
    }
  }

  if (!tryComputeDifferences) return [fragment];

  if (fragmentsPolicy === 'WORDS') {
    return createInnerWordFragments(fragment, subSequence1, subSequence2, policy);
  }
  else if (fragmentsPolicy === 'CHARS') {
    return createInnerCharFragments(fragment, subSequence1, subSequence2, policy);
  }
  else {
    throw new IllegalArgumentException(fragmentsPolicy);
  }
}

function createInnerWordFragments(fragment: LineFragment,
                                  subSequence1: string, subSequence2: string,
                                  policy: ComparisonPolicy): LineFragment[] {
  const lineBlocks = ByWordRt.compareAndSplit(subSequence1, subSequence2, policy);

  const startOffset1 = fragment.startOffset1;
  const startOffset2 = fragment.startOffset2;

  let currentStartLine1 = fragment.startLine1;
  let currentStartLine2 = fragment.startLine2;

  const chunks: LineFragment[] = [];
  for (let i = 0; i < lineBlocks.length; i++) {
    const block = lineBlocks[i];
    const offsets = block.offsets;

    // special case for last line to void problem with empty last line
    const currentEndLine1 = i !== lineBlocks.length - 1 ? currentStartLine1 + block.newlines1 : fragment.endLine1;
    const currentEndLine2 = i !== lineBlocks.length - 1 ? currentStartLine2 + block.newlines2 : fragment.endLine2;

    chunks.push(new LineFragmentImpl(currentStartLine1, currentEndLine1, currentStartLine2, currentEndLine2,
                                     offsets.start1 + startOffset1, offsets.end1 + startOffset1,
                                     offsets.start2 + startOffset2, offsets.end2 + startOffset2,
                                     block.fragments));

    currentStartLine1 = currentEndLine1;
    currentStartLine2 = currentEndLine2;
  }
  return chunks;
}

function createInnerCharFragments(fragment: LineFragment,
                                  subSequence1: string, subSequence2: string,
                                  policy: ComparisonPolicy): LineFragment[] {
  const innerChanges = doCompareChars(subSequence1, subSequence2, policy);
  return [LineFragmentImpl.withInnerFragments(fragment, innerChanges)];
}

function doCompareChars(text1: string, text2: string, policy: ComparisonPolicy): DiffFragment[] {
  let iterable: DiffIterable;
  if (policy === 'DEFAULT') {
    iterable = ByCharRt.compareTwoStep(text1, text2);
  }
  else if (policy === 'TRIM_WHITESPACES') {
    iterable = ByCharRt.compareTrimWhitespaces(text1, text2);
  }
  else {
    iterable = ByCharRt.compareIgnoreWhitespaces(text1, text2);
  }

  return ByWordRt.convertIntoDiffFragments(iterable);
}

//
// Fragments
//

export function convertIntoLineFragments(boundaryRange: Range,
                                         lineOffsets1: LineOffsets, lineOffsets2: LineOffsets,
                                         changes: DiffIterable): LineFragment[] {
  const fragments: LineFragment[] = [];
  for (const range of changes.iterateChanges()) {
    const startLine1 = range.start1 + boundaryRange.start1;
    const startLine2 = range.start2 + boundaryRange.start2;
    const endLine1 = range.end1 + boundaryRange.start1;
    const endLine2 = range.end2 + boundaryRange.start2;
    fragments.push(createLineFragment(startLine1, endLine1, startLine2, endLine2, lineOffsets1, lineOffsets2));
  }
  return fragments;
}

export function createLineFragment(startLine1: number, endLine1: number,
                                   startLine2: number, endLine2: number,
                                   lineOffsets1: LineOffsets, lineOffsets2: LineOffsets): LineFragment {
  const offsets1 = getOffsets(lineOffsets1, startLine1, endLine1);
  const offsets2 = getOffsets(lineOffsets2, startLine2, endLine2);
  return new LineFragmentImpl(startLine1, endLine1, startLine2, endLine2,
                              offsets1.first, offsets1.second, offsets2.first, offsets2.second);
}

function getOffsets(lineOffsets: LineOffsets, startIndex: number, endIndex: number): IntPair {
  if (startIndex === endIndex) {
    let offset: number;
    if (startIndex < lineOffsets.lineCount) {
      offset = lineOffsets.getLineStart(startIndex);
    }
    else {
      offset = lineOffsets.getLineEnd(lineOffsets.lineCount - 1, true);
    }
    return new IntPair(offset, offset);
  }
  else {
    const offset1 = lineOffsets.getLineStart(startIndex);
    const offset2 = lineOffsets.getLineEnd(endIndex - 1, true);
    return new IntPair(offset1, offset2);
  }
}

//
// Post process line fragments
//

export function squash(oldFragments: readonly LineFragment[]): readonly LineFragment[] {
  if (oldFragments.length === 0) return oldFragments;

  const newFragments: LineFragment[] = [];
  processAdjoining(oldFragments, fragments => newFragments.push(doSquash(fragments)));
  return newFragments;
}

export function processBlocks(oldFragments: readonly LineFragment[],
                              text1: string, text2: string,
                              policy: ComparisonPolicy,
                              squash: boolean, trim: boolean): readonly LineFragment[] {
  if (!squash && !trim) return oldFragments;
  if (oldFragments.length === 0) return oldFragments;

  const newFragments: LineFragment[] = [];
  processAdjoining(oldFragments, fragments => {
    for (const f of processAdjoiningBlock(fragments, text1, text2, policy, squash, trim)) newFragments.push(f);
  });
  return newFragments;
}

function processAdjoining(oldFragments: readonly LineFragment[],
                          consumer: (fragments: readonly LineFragment[]) => void): void {
  let startIndex = 0;
  for (let i = 1; i < oldFragments.length; i++) {
    if (!isAdjoining(oldFragments[i - 1], oldFragments[i])) {
      consumer(oldFragments.slice(startIndex, i));
      startIndex = i;
    }
  }
  if (startIndex < oldFragments.length) {
    consumer(oldFragments.slice(startIndex, oldFragments.length));
  }
}

/** Java: `processAdjoining(List<LineFragment> fragments, text1, text2, policy, squash, trim)`. */
function processAdjoiningBlock(fragments: readonly LineFragment[],
                               text1: string, text2: string,
                               policy: ComparisonPolicy, squash: boolean, trim: boolean): readonly LineFragment[] {
  let start = 0;
  let end = fragments.length;

  // TODO: trim empty leading/trailing lines
  if (trim && policy === 'IGNORE_WHITESPACES') {
    while (start < end) {
      const fragment = fragments[start];
      const sequence1 = text1.substring(fragment.startOffset1, fragment.endOffset1);
      const sequence2 = text2.substring(fragment.startOffset2, fragment.endOffset2);

      if ((fragment.innerFragments === null || fragment.innerFragments.length !== 0) &&
          !ComparisonUtil.isEquals(sequence1, sequence2, 'IGNORE_WHITESPACES')) {
        break;
      }
      start++;
    }
    while (start < end) {
      const fragment = fragments[end - 1];
      const sequence1 = text1.substring(fragment.startOffset1, fragment.endOffset1);
      const sequence2 = text2.substring(fragment.startOffset2, fragment.endOffset2);

      if ((fragment.innerFragments === null || fragment.innerFragments.length !== 0) &&
          !ComparisonUtil.isEquals(sequence1, sequence2, 'IGNORE_WHITESPACES')) {
        break;
      }
      end--;
    }
  }

  if (start === end) return [];
  if (squash) {
    return [doSquash(fragments.slice(start, end))];
  }
  return fragments.slice(start, end);
}

function doSquash(oldFragments: readonly LineFragment[]): LineFragment {
  if (oldFragments.length === 1) return oldFragments[0];

  const firstFragment = oldFragments[0];
  const lastFragment = oldFragments[oldFragments.length - 1];

  const newInnerFragments: DiffFragment[] = [];
  for (const fragment of oldFragments) {
    for (const innerFragment of extractInnerFragments(fragment)) {
      const shift1 = fragment.startOffset1 - firstFragment.startOffset1;
      const shift2 = fragment.startOffset2 - firstFragment.startOffset2;

      const previousFragment = newInnerFragments.length > 0 ? newInnerFragments[newInnerFragments.length - 1] : null;
      if (previousFragment === null || !isAdjoiningInner(previousFragment, innerFragment, shift1, shift2)) {
        newInnerFragments.push(new DiffFragmentImpl(innerFragment.startOffset1 + shift1, innerFragment.endOffset1 + shift1,
                                                    innerFragment.startOffset2 + shift2, innerFragment.endOffset2 + shift2));
      }
      else {
        newInnerFragments.pop();
        newInnerFragments.push(new DiffFragmentImpl(previousFragment.startOffset1, innerFragment.endOffset1 + shift1,
                                                    previousFragment.startOffset2, innerFragment.endOffset2 + shift2));
      }
    }
  }

  return new LineFragmentImpl(firstFragment.startLine1, lastFragment.endLine1,
                              firstFragment.startLine2, lastFragment.endLine2,
                              firstFragment.startOffset1, lastFragment.endOffset1,
                              firstFragment.startOffset2, lastFragment.endOffset2,
                              newInnerFragments);
}

function isAdjoining(beforeFragment: LineFragment, afterFragment: LineFragment): boolean {
  if (beforeFragment.endLine1 !== afterFragment.startLine1 ||
      beforeFragment.endLine2 !== afterFragment.startLine2 ||
      beforeFragment.endOffset1 !== afterFragment.startOffset1 ||
      beforeFragment.endOffset2 !== afterFragment.startOffset2) {
    return false;
  }

  return true;
}

function isAdjoiningInner(beforeFragment: DiffFragment, afterFragment: DiffFragment,
                          shift1: number, shift2: number): boolean {
  if (beforeFragment.endOffset1 !== afterFragment.startOffset1 + shift1 ||
      beforeFragment.endOffset2 !== afterFragment.startOffset2 + shift2) {
    return false;
  }

  return true;
}

function extractInnerFragments(lineFragment: LineFragment): readonly DiffFragment[] {
  if (lineFragment.innerFragments !== null) return lineFragment.innerFragments;

  const length1 = lineFragment.endOffset1 - lineFragment.startOffset1;
  const length2 = lineFragment.endOffset2 - lineFragment.startOffset2;
  return [new DiffFragmentImpl(0, length1, 0, length2)];
}

function getLineContents(start: number, end: number, text: string, lineOffsets: LineOffsets): string[] {
  const lines: string[] = [];
  for (let line = start; line < end; line++) {
    lines.push(text.substring(lineOffsets.getLineStart(line), lineOffsets.getLineEnd(line)));
  }
  return lines;
}
