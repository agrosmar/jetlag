// Ported from platform/util/diff/src/com/intellij/diff/util/Side.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0). Only the members the comparison engine uses.

export class Side {
  static readonly LEFT: Side = new Side(0);
  static readonly RIGHT: Side = new Side(1);

  readonly index: number;

  private constructor(index: number) {
    this.index = index;
  }

  get isLeft(): boolean {
    return this.index === 0;
  }

  other(): Side {
    return this.isLeft ? Side.RIGHT : Side.LEFT;
  }

  select<T>(left: T, right: T): T {
    return this.isLeft ? left : right;
  }

  selectNotNull<T>(left: T, right: T): T {
    return this.isLeft ? left : right;
  }

  static fromLeft(isLeft: boolean): Side {
    return isLeft ? Side.LEFT : Side.RIGHT;
  }
}
