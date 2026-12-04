// Not a port of a single file: stand-ins for Kotlin's check()/require() and the JDK exceptions that the
// ported IntelliJ code (Apache-2.0, tag idea/261.25134.95) can throw. Class names match the Java
// simple names, so a failure can be compared with the reference engine.

export class IllegalStateException extends Error {
  constructor(message?: string) {
    super(message);
    this.name = 'IllegalStateException';
  }
}

export class IllegalArgumentException extends Error {
  constructor(message?: string) {
    super(message);
    this.name = 'IllegalArgumentException';
  }
}

export class IndexOutOfBoundsException extends Error {
  constructor(message?: string) {
    super(message);
    this.name = 'IndexOutOfBoundsException';
  }
}

/** Kotlin `check(value)`: throws IllegalStateException. */
export function check(value: boolean, message?: string): void {
  if (!value) throw new IllegalStateException(message ?? 'Check failed.');
}

/** Kotlin `require(value)`: throws IllegalArgumentException. */
export function require(value: boolean, message?: string): void {
  if (!value) throw new IllegalArgumentException(message ?? 'Failed requirement.');
}
