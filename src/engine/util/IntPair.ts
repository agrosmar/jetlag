// Ported from com.intellij.util.IntPair (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).

export class IntPair {
  readonly first: number;
  readonly second: number;

  constructor(first: number, second: number) {
    this.first = first;
    this.second = second;
  }
}
