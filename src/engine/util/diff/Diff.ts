// Ported from platform/util/diff/src/com/intellij/util/diff/Diff.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).
//
// Ported: buildChanges for object arrays and for int arrays, Change, ChangeBuilder.
// Not ported (not used by the text comparison pipeline): buildChanges(CharSequence, CharSequence),
// splitLines, translateLine, linesDiff.

import { Enumerator } from '../../diff/util/Enumerator.ts';
import type { Equatable } from '../../diff/util/Enumerator.ts';
import type { BitSet } from './BitSet.ts';
import { DiffConfig } from './DiffConfig.ts';
import { FilesTooBigForDiffException } from './FilesTooBigForDiffException.ts';
import type { LCSBuilder } from './LCSBuilder.ts';
import { MyersLCS } from './MyersLCS.ts';
import { PatienceIntLCS } from './PatienceIntLCS.ts';
import { Reindexer } from './Reindexer.ts';

/**
 * Kotlin: `fun <T> buildChanges(objects1: Array<T>, objects2: Array<T>): Change?`
 * @throws FilesTooBigForDiffException
 */
export function buildChanges<T extends Equatable>(objects1: readonly T[], objects2: readonly T[]): Change | null {
  const startShift = getStartShift(objects1, objects2);
  const endCut = getEndCut(objects1, objects2, startShift);

  const changeRef = doBuildChangesFast(objects1.length, objects2.length, startShift, endCut);
  if (changeRef !== null) return changeRef.value;

  const enumerator = new Enumerator<T>();
  const ints1 = enumerator.enumerate(objects1, startShift, endCut);
  const ints2 = enumerator.enumerate(objects2, startShift, endCut);
  return doBuildChanges(ints1, ints2, new ChangeBuilder(startShift));
}

/**
 * Kotlin: `fun buildChanges(array1: IntArray, array2: IntArray): Change?`
 * @throws FilesTooBigForDiffException
 */
export function buildChangesInt(array1: Int32Array, array2: Int32Array): Change | null {
  const startShift = getStartShiftInt(array1, array2);
  const endCut = getEndCutInt(array1, array2, startShift);

  const changeRef = doBuildChangesFast(array1.length, array2.length, startShift, endCut);
  if (changeRef !== null) return changeRef.value;

  const copyArray = startShift !== 0 || endCut !== 0;
  // Kotlin copies (copyOfRange); a view is equivalent because the arrays are never written to.
  const ints1 = copyArray ? array1.subarray(startShift, array1.length - endCut) : array1;
  const ints2 = copyArray ? array2.subarray(startShift, array2.length - endCut) : array2;
  return doBuildChanges(ints1, ints2, new ChangeBuilder(startShift));
}

interface Ref<T> {
  readonly value: T | null;
}

function doBuildChangesFast(length1: number, length2: number, startShift: number, endCut: number): Ref<Change> | null {
  const trimmedLength1 = length1 - startShift - endCut;
  const trimmedLength2 = length2 - startShift - endCut;
  if (trimmedLength1 !== 0 && trimmedLength2 !== 0) return null;
  const change = trimmedLength1 !== 0 || trimmedLength2 !== 0
    ? new Change(startShift, startShift, trimmedLength1, trimmedLength2, null)
    : null;
  return { value: change };
}

/** @throws FilesTooBigForDiffException */
function doBuildChanges(ints1: Int32Array, ints2: Int32Array, builder: ChangeBuilder): Change | null {
  const reindexer = new Reindexer(); // discard unique elements, that have no chance to be matched
  const discarded = reindexer.discardUnique(ints1, ints2);

  if (discarded[0].length === 0 && discarded[1].length === 0) {
    // assert trimmedLength > 0
    builder.addChange(ints1.length, ints2.length);
    return builder.firstChange;
  }

  let changes: BitSet[];
  if (DiffConfig.USE_PATIENCE_ALG) {
    const patienceIntLCS = new PatienceIntLCS(discarded[0], discarded[1]);
    patienceIntLCS.execute();
    changes = patienceIntLCS.changes;
  }
  else {
    try {
      const intLCS = new MyersLCS(discarded[0], discarded[1]);
      intLCS.executeWithThreshold();
      changes = intLCS.changes;
    }
    catch (e) {
      if (!(e instanceof FilesTooBigForDiffException)) throw e;
      const patienceIntLCS = new PatienceIntLCS(discarded[0], discarded[1]);
      patienceIntLCS.execute(true);
      changes = patienceIntLCS.changes;
    }
  }

  reindexer.reindex(changes, builder);
  return builder.firstChange;
}

function getStartShift<T extends Equatable>(o1: readonly T[], o2: readonly T[]): number {
  const size = Math.min(o1.length, o2.length);
  let idx = 0;
  for (let i = 0; i < size; i++) {
    if (o1[i].key !== o2[i].key) break;
    ++idx;
  }
  return idx;
}

function getEndCut<T extends Equatable>(o1: readonly T[], o2: readonly T[], startShift: number): number {
  const size = Math.min(o1.length, o2.length) - startShift;
  let idx = 0;

  for (let i = 0; i < size; i++) {
    if (o1[o1.length - i - 1].key !== o2[o2.length - i - 1].key) break;
    ++idx;
  }
  return idx;
}

function getStartShiftInt(o1: Int32Array, o2: Int32Array): number {
  const size = Math.min(o1.length, o2.length);
  let idx = 0;
  for (let i = 0; i < size; i++) {
    if (o1[i] !== o2[i]) break;
    ++idx;
  }
  return idx;
}

function getEndCutInt(o1: Int32Array, o2: Int32Array, startShift: number): number {
  const size = Math.min(o1.length, o2.length) - startShift;
  let idx = 0;

  for (let i = 0; i < size; i++) {
    if (o1[o1.length - i - 1] !== o2[o2.length - i - 1]) break;
    ++idx;
  }
  return idx;
}

/** Cons an additional entry onto the front of an edit script OLD.
 * LINE0 and LINE1 are the first affected lines in the two files (origin 0).
 * DELETED is the number of lines deleted here from file 0.
 * INSERTED is the number of lines inserted here in file 1.
 *
 * If DELETED is 0 then LINE0 is the number of the line before
 * which the insertion was done; vice versa for INSERTED and LINE1.   */
export class Change {
  /** Line number of 1st deleted line.   */
  readonly line0: number;
  /** Line number of 1st inserted line.   */
  readonly line1: number;
  /** # lines of file 0 changed here.   */
  readonly deleted: number;
  /** # lines of file 1 changed here.   */
  readonly inserted: number;
  /** Previous or next edit command. */
  link: Change | null;

  constructor(line0: number, line1: number, deleted: number, inserted: number, link: Change | null) {
    this.line0 = line0;
    this.line1 = line1;
    this.deleted = deleted;
    this.inserted = inserted;
    this.link = link;
  }

  toString(): string {
    return `change[inserted=${this.inserted}, deleted=${this.deleted}, line0=${this.line0}, line1=${this.line1}]`;
  }
}

export class ChangeBuilder implements LCSBuilder {
  private myIndex1 = 0;
  private myIndex2 = 0;
  private _firstChange: Change | null = null;
  private myLastChange: Change | null = null;

  constructor(startShift: number) {
    this.skip(startShift, startShift);
  }

  get firstChange(): Change | null {
    return this._firstChange;
  }

  addChange(first: number, second: number): void {
    const change = new Change(this.myIndex1, this.myIndex2, first, second, null);
    if (this.myLastChange !== null) {
      this.myLastChange.link = change;
    }
    else {
      this._firstChange = change;
    }
    this.myLastChange = change;
    this.skip(first, second);
  }

  private skip(first: number, second: number): void {
    this.myIndex1 += first;
    this.myIndex2 += second;
  }

  addEqual(length: number): void {
    this.skip(length, length);
  }
}
