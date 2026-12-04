// Ported from platform/util/diff/src/com/intellij/diff/util/Enumerator.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).

/**
 * Stand-in for Java equals()/hashCode(): two elements are equal exactly when their keys are equal.
 * Every element type that goes through the object diff (ByLineRt.Line, ByWordRt.WordChunk,
 * ByWordRt.NewlineChunk) defines a key that yields the same equality classes as its Kotlin equals().
 */
export interface Equatable {
  readonly key: string;
}

export class Enumerator<T extends Equatable> {
  private readonly numbers = new Map<string, number>();
  private nextNumber = 1;

  enumerate(objects: readonly T[], startShift: number = 0, endCut: number = 0): Int32Array {
    const size = objects.length - startShift - endCut;
    const result = new Int32Array(size);
    for (let i = 0; i < size; i++) {
      result[i] = this.enumerateOne(objects[startShift + i]);
    }
    return result;
  }

  private enumerateOne(obj: T): number {
    if (obj == null) return 0;

    let number = this.numbers.get(obj.key);
    if (number === undefined) {
      number = this.nextNumber++;
      this.numbers.set(obj.key, number);
    }
    return number;
  }
}
