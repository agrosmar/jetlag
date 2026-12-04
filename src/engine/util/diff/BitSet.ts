// Ported from platform/util/diff/src/com/intellij/util/diff/BitSet.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).
//
// Only the operations the comparison engine uses are ported (get, set, range set). The Kotlin class
// packs bits into a LongArray; here one byte per bit is used. The observable behavior is the same:
// the set grows on write, and reading at or after `size` returns false.

import { IndexOutOfBoundsException } from '../Preconditions.ts';

export class BitSet {
  private bits: Uint8Array;
  private _size: number;

  constructor(size: number = 64) {
    this.bits = new Uint8Array(size);
    this._size = size;
  }

  /** Actual number of bits available in the set. All bits with indices >= size assumed to be 0 */
  get size(): number {
    return this._size;
  }

  private ensureCapacity(index: number): void {
    if (index < 0) {
      throw new IndexOutOfBoundsException();
    }
    if (index >= this._size) {
      this._size = index + 1;
      if (index >= this.bits.length) {
        const newBits = new Uint8Array(Math.max(index + 1, this.bits.length * 2));
        newBits.set(this.bits);
        this.bits = newBits;
      }
    }
  }

  /** Set the bit specified to the specified value. Kotlin: `operator fun set(index, value)`. */
  set(index: number, value: boolean): void {
    this.ensureCapacity(index);
    this.bits[index] = value ? 1 : 0;
  }

  /** Sets the bits with indices between [from] (inclusive) and [to] (exclusive). Kotlin: `set(from, to, value = true)`. */
  setRange(from: number, to: number, value: boolean = true): void {
    const endInclusive = to - 1;
    if (from < 0 || endInclusive < -1) {
      throw new IndexOutOfBoundsException();
    }
    if (from > endInclusive) { // Empty range.
      return;
    }
    this.ensureCapacity(endInclusive);
    this.bits.fill(value ? 1 : 0, from, to);
  }

  /** Returns a value of a bit with the [index] specified. */
  get(index: number): boolean {
    if (index < 0) {
      throw new IndexOutOfBoundsException();
    }
    if (index >= this._size) {
      return false;
    }
    return this.bits[index] !== 0;
  }
}
