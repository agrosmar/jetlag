// Ported from platform/util/diff/src/com/intellij/diff/tools/util/text/LineOffsets.kt and LineOffsetsImpl.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).

import { binarySearch } from '../../../../util/diff/Reindexer.ts';
import { IndexOutOfBoundsException } from '../../../../util/Preconditions.ts';

export interface LineOffsets {
  getLineStart(line: number): number;

  /**
   * includeNewline = false by default
   */
  getLineEnd(line: number, includeNewline?: boolean): number;

  getLineNumber(offset: number): number;

  readonly lineCount: number;

  readonly textLength: number;
}

export class LineOffsetsImpl implements LineOffsets {
  private readonly myLineEnds: Int32Array;
  readonly textLength: number;

  private constructor(lineEnds: Int32Array, textLength: number) {
    this.myLineEnds = lineEnds;
    this.textLength = textLength;
  }

  getLineStart(line: number): number {
    this.checkLineIndex(line);
    if (line === 0) return 0;
    return this.myLineEnds[line - 1] + 1;
  }

  /** Kotlin: `getLineEnd(line)` and `getLineEnd(line, includeNewline)`. */
  getLineEnd(line: number, includeNewline: boolean = false): number {
    this.checkLineIndex(line);
    return this.myLineEnds[line] + (includeNewline && line !== this.myLineEnds.length - 1 ? 1 : 0);
  }

  getLineNumber(offset: number): number {
    if (offset < 0 || offset > this.textLength) {
      throw new IndexOutOfBoundsException(`Wrong offset: ${offset}. Available text length: ${this.textLength}`);
    }
    if (offset === 0) return 0;
    if (offset === this.textLength) return this.lineCount - 1;

    const bsResult = binarySearch(this.myLineEnds, offset);
    return bsResult >= 0 ? bsResult : -bsResult - 1;
  }

  get lineCount(): number {
    return this.myLineEnds.length;
  }

  private checkLineIndex(index: number): void {
    if (index < 0 || index >= this.lineCount) {
      throw new IndexOutOfBoundsException(`Wrong line: ${index}. Available lines count: ${this.lineCount}`);
    }
  }

  static create(text: string): LineOffsets {
    const ends: number[] = [];

    let index = 0;
    while (true) {
      const lineEnd = text.indexOf('\n', index);
      if (lineEnd !== -1) {
        ends.push(lineEnd);
        index = lineEnd + 1;
      }
      else {
        ends.push(text.length);
        break;
      }
    }

    return new LineOffsetsImpl(Int32Array.from(ends), text.length);
  }
}
