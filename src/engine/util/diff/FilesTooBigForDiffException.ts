// Ported from platform/util/diff/src/com/intellij/util/diff/FilesTooBigForDiffException.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).

export class FilesTooBigForDiffException extends Error {
  constructor() {
    super('Can not calculate diff. File is too big and there are too many changes.');
    this.name = 'FilesTooBigForDiffException';
  }
}
