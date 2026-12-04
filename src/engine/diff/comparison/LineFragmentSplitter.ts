// Ported from platform/util/diff/src/com/intellij/diff/comparison/LineFragmentSplitter.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).

import { check } from '../../util/Preconditions.ts';
import { Range } from '../util/Range.ts';
import { NewlineChunk } from './ByWordRt.ts';
import type { InlineChunk } from './ByWordRt.ts';
import { isEquals } from './ComparisonUtil.ts';
import type { FairDiffIterable } from './iterables/DiffIterable.ts';

/*
 * Given matchings on words, split initial line block into 'logically different' line blocks
 */
export class LineFragmentSplitter {
  private readonly myText1: string;
  private readonly myText2: string;
  private readonly myWords1: readonly InlineChunk[];
  private readonly myWords2: readonly InlineChunk[];
  private readonly myIterable: FairDiffIterable;

  private readonly myResult: WordBlock[] = [];

  private last1 = -1;
  private last2 = -1;
  private pendingChunk: PendingChunk | null = null;

  constructor(text1: string, text2: string,
              words1: readonly InlineChunk[], words2: readonly InlineChunk[],
              iterable: FairDiffIterable) {
    this.myText1 = text1;
    this.myText2 = text2;
    this.myWords1 = words1;
    this.myWords2 = words2;
    this.myIterable = iterable;
  }

  // indexes here are a bit tricky
  // -1 - the beginning of file, words.size() - end of file, everything in between - InlineChunks (words or newlines)
  run(): WordBlock[] {
    let hasEqualWords = false;
    for (const range of this.myIterable.iterateUnchanged()) {
      const count = range.end1 - range.start1;
      for (let i = 0; i < count; i++) {
        const index1 = range.start1 + i;
        const index2 = range.start2 + i;

        if (isNewline(this.myWords1, index1) && isNewline(this.myWords2, index2)) { // split by matched newlines
          this.addLineChunk(index1, index2, hasEqualWords);
          hasEqualWords = false;
        }
        else {
          if (isFirstInLine(this.myWords1, index1) && isFirstInLine(this.myWords2, index2)) { // split by matched first word in line
            this.addLineChunk(index1 - 1, index2 - 1, hasEqualWords);
            hasEqualWords = false;
          }
          // TODO: split by 'last word in line' + 'last word in whole sequence' ?
          hasEqualWords = true;
        }
      }
    }
    this.addLineChunk(this.myWords1.length, this.myWords2.length, hasEqualWords);

    if (this.pendingChunk !== null) {
      this.myResult.push(this.pendingChunk.block);
    }

    return this.myResult;
  }

  private addLineChunk(end1: number, end2: number, hasEqualWords: boolean): void {
    if (this.last1 > end1 || this.last2 > end2) return;

    const chunk = this.createChunk(this.last1, this.last2, end1, end2, hasEqualWords);
    if (chunk.block.offsets.isEmpty) return;

    const pending = this.pendingChunk;
    if (pending !== null) {
      if (shouldMergeChunks(pending, chunk)) {
        this.pendingChunk = mergeChunks(pending, chunk);
      }
      else {
        this.myResult.push(pending.block);
        this.pendingChunk = chunk;
      }
    }
    else {
      this.pendingChunk = chunk;
    }

    this.last1 = end1;
    this.last2 = end2;
  }

  private createChunk(start1: number, start2: number, end1: number, end2: number, hasEqualWords: boolean): PendingChunk {
    const startOffset1 = getOffset(this.myWords1, this.myText1, start1);
    const startOffset2 = getOffset(this.myWords2, this.myText2, start2);
    const endOffset1 = getOffset(this.myWords1, this.myText1, end1);
    const endOffset2 = getOffset(this.myWords2, this.myText2, end2);

    start1 = Math.max(0, start1 + 1);
    start2 = Math.max(0, start2 + 1);
    end1 = Math.min(end1 + 1, this.myWords1.length);
    end2 = Math.min(end2 + 1, this.myWords2.length);

    const block = new WordBlock(
      new Range(start1, end1, start2, end2),
      new Range(startOffset1, endOffset1, startOffset2, endOffset2),
    );

    return new PendingChunk(block, hasEqualWords, this.hasWordsInside(block), this.isEqualsIgnoreWhitespace(block));
  }

  private isEqualsIgnoreWhitespace(block: WordBlock): boolean {
    const sequence1 = this.myText1.substring(block.offsets.start1, block.offsets.end1);
    const sequence2 = this.myText2.substring(block.offsets.start2, block.offsets.end2);
    return isEquals(sequence1, sequence2, 'IGNORE_WHITESPACES');
  }

  private hasWordsInside(block: WordBlock): boolean {
    for (let i = block.words.start1; i < block.words.end1; i++) {
      if (!(this.myWords1[i] instanceof NewlineChunk)) return true;
    }
    for (let i = block.words.start2; i < block.words.end2; i++) {
      if (!(this.myWords2[i] instanceof NewlineChunk)) return true;
    }
    return false;
  }
}

//
// Helpers
//

export class WordBlock {
  readonly words: Range;
  readonly offsets: Range;

  constructor(words: Range, offsets: Range) {
    this.words = words;
    this.offsets = offsets;
  }
}

class PendingChunk {
  readonly block: WordBlock;
  readonly hasEqualWords: boolean;
  readonly hasWordsInside: boolean;
  readonly isEqualIgnoreWhitespaces: boolean;

  constructor(block: WordBlock, hasEqualWords: boolean, hasWordsInside: boolean, isEqualIgnoreWhitespaces: boolean) {
    this.block = block;
    this.hasEqualWords = hasEqualWords;
    this.hasWordsInside = hasWordsInside;
    this.isEqualIgnoreWhitespaces = isEqualIgnoreWhitespaces;
  }
}

function shouldMergeChunks(chunk1: PendingChunk, chunk2: PendingChunk): boolean {
  if (!chunk1.hasEqualWords && !chunk2.hasEqualWords) return true; // combine lines, that matched only by '\n'

  if (chunk1.isEqualIgnoreWhitespaces && chunk2.isEqualIgnoreWhitespaces) return true; // combine whitespace-only changed lines

  if (!chunk1.hasWordsInside || !chunk2.hasWordsInside) return true; // squash block without words in it

  return false;
}

function mergeChunks(chunk1: PendingChunk, chunk2: PendingChunk): PendingChunk {
  const block1 = chunk1.block;
  const block2 = chunk2.block;
  const newBlock = new WordBlock(new Range(block1.words.start1, block2.words.end1, block1.words.start2, block2.words.end2),
                                 new Range(block1.offsets.start1, block2.offsets.end1, block1.offsets.start2, block2.offsets.end2));
  return new PendingChunk(newBlock,
                          chunk1.hasEqualWords || chunk2.hasEqualWords,
                          chunk1.hasWordsInside || chunk2.hasWordsInside,
                          chunk1.isEqualIgnoreWhitespaces && chunk2.isEqualIgnoreWhitespaces);
}

function getOffset(words: readonly InlineChunk[], text: string, index: number): number {
  if (index === -1) return 0;
  if (index === words.length) return text.length;
  const chunk = words[index];
  check(chunk instanceof NewlineChunk);
  return chunk.offset2;
}

function isNewline(words1: readonly InlineChunk[], index: number): boolean {
  return words1[index] instanceof NewlineChunk;
}

function isFirstInLine(words1: readonly InlineChunk[], index: number): boolean {
  if (index === 0) return true;
  return words1[index - 1] instanceof NewlineChunk;
}
