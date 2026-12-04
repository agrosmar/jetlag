// Ported from platform/util/diff/src/com/intellij/diff/fragments/DiffFragment.kt and DiffFragmentImpl.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).

import { require } from '../../util/Preconditions.ts';

/**
 * Modified part of the text
 */
export interface DiffFragment {
  readonly startOffset1: number;
  readonly endOffset1: number;
  readonly startOffset2: number;
  readonly endOffset2: number;
}

export class DiffFragmentImpl implements DiffFragment {
  readonly startOffset1: number;
  readonly endOffset1: number;
  readonly startOffset2: number;
  readonly endOffset2: number;

  constructor(startOffset1: number, endOffset1: number, startOffset2: number, endOffset2: number) {
    this.startOffset1 = startOffset1;
    this.endOffset1 = endOffset1;
    this.startOffset2 = startOffset2;
    this.endOffset2 = endOffset2;

    require(startOffset1 !== endOffset1 || startOffset2 !== endOffset2, 'DiffFragmentImpl should not be empty: ' + this.toString());
    require(startOffset1 <= endOffset1 && startOffset2 <= endOffset2, 'DiffFragmentImpl is invalid: ' + this.toString());
  }

  toString(): string {
    return `DiffFragmentImpl [${this.startOffset1}, ${this.endOffset1}) - [${this.startOffset2}, ${this.endOffset2})`;
  }
}
