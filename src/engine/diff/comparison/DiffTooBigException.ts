// Ported from platform/util/diff/src/com/intellij/diff/comparison/DiffTooBigException.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).

/** Exported from the engine's public API as `DiffTooBigError`. */
export class DiffTooBigException extends Error {
  constructor() {
    super('Diff is too big');
    this.name = 'DiffTooBigError';
  }
}
