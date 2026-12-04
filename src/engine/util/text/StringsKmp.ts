// Ported from platform/util/base/multiplatform/src/com/intellij/openapi/util/text/StringsKmp.kt
// (IntelliJ IDEA tag idea/261.25134.95, Apache-2.0).
//
// Ported: equalsIgnoreWhitespaces, equalsTrimWhitespaces. The stringHashCode* functions are not ported:
// hashes are only used for equals()/hashCode() of diffed elements, which is replaced by string keys
// (see diff/util/Enumerator.ts). Note that "whitespace" here is only '\n', '\t' and ' '.

// from Strings.isWhiteSpace
function isSpaceEnterOrTab(c: number): boolean {
  return c === 10 || c === 9 || c === 32;
}

export function equalsIgnoreWhitespaces(self: string, other: string): boolean {
  const len1 = self.length;
  const len2 = other.length;

  let index1 = 0;
  let index2 = 0;
  while (index1 < len1 && index2 < len2) {
    if (self.charCodeAt(index1) === other.charCodeAt(index2)) {
      index1++;
      index2++;
      continue;
    }

    let skipped = false;
    while (index1 !== len1 && isSpaceEnterOrTab(self.charCodeAt(index1))) {
      skipped = true;
      index1++;
    }
    while (index2 !== len2 && isSpaceEnterOrTab(other.charCodeAt(index2))) {
      skipped = true;
      index2++;
    }

    if (!skipped) return false;
  }

  while (index1 !== len1) {
    if (!isSpaceEnterOrTab(self.charCodeAt(index1))) return false;
    index1++;
  }
  while (index2 !== len2) {
    if (!isSpaceEnterOrTab(other.charCodeAt(index2))) return false;
    index2++;
  }

  return true;
}

export function equalsTrimWhitespaces(self: string, other: string): boolean {
  return trimWhitespace(self) === trimWhitespace(other);
}

export function trimWhitespace(self: string): string {
  let start = 0;
  let end = self.length;
  while (start < end) {
    const c = self.charCodeAt(start);
    if (!isSpaceEnterOrTab(c)) break;
    start++;
  }

  while (start < end) {
    const c = self.charCodeAt(end - 1);
    if (!isSpaceEnterOrTab(c)) break;
    end--;
  }
  return self.substring(start, end);
}
