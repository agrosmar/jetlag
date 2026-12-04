// Ported from platform/util/diff/src/com/intellij/diff/util/Range.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).

import { check } from '../../util/Preconditions.ts';

/**
 * Stores half-open intervals [start, end).
 */
export class Range {
  readonly start1: number;
  readonly end1: number;
  readonly start2: number;
  readonly end2: number;

  constructor(start1: number, end1: number, start2: number, end2: number) {
    check(start1 <= end1 && start2 <= end2, `[${start1}, ${end1}, ${start2}, ${end2}]`);
    this.start1 = start1;
    this.end1 = end1;
    this.start2 = start2;
    this.end2 = end2;
  }

  get isEmpty(): boolean {
    return this.start1 === this.end1 && this.start2 === this.end2;
  }

  toString(): string {
    return `[${this.start1}, ${this.end1}) - [${this.start2}, ${this.end2})`;
  }
}
