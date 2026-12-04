// Ported from platform/util/diff/src/com/intellij/util/diff/LCSBuilder.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).

export interface LCSBuilder {
  addEqual(length: number): void;
  addChange(first: number, second: number): void;
}
