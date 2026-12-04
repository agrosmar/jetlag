// Differential test of src/engine against the real IntelliJ engine.
//
// Usage: node test/engine/golden.test.ts <cases-dir> [<cases-dir>...] [--max-report=N] [--only=<part of a case name>]
//
// Every case is a folder with a.txt, b.txt and expected.json. expected.json is written by the reference
// runner (RefDiff.java, runs ComparisonManagerImpl from the IntelliJ installation) and has 16 keys
// "<IgnorePolicy>/<HighlightPolicy>", each an array of
//   [startLine1, endLine1, startLine2, endLine2, startOffset1, endOffset1, startOffset2, endOffset2, inner | null]
// with inner = [[s1, e1, s2, e2], ...], or {"error": "<Java exception simple name>"}.
// Both sides normalize \r\n and \r to \n before comparing.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { compareTexts, DiffTooBigError } from '../../src/engine/index.ts';
import type { HighlightPolicy, IgnorePolicy, LineFragment } from '../../src/engine/index.ts';

const IGNORE: IgnorePolicy[] = ['DEFAULT', 'TRIM_WHITESPACES', 'IGNORE_WHITESPACES', 'IGNORE_WHITESPACES_CHUNKS'];
const HIGHLIGHT: HighlightPolicy[] = ['BY_LINE', 'BY_WORD', 'BY_WORD_SPLIT', 'BY_CHAR'];

type ExpectedFragment = [number, number, number, number, number, number, number, number, number[][] | null];
type Expected = ExpectedFragment[] | { error: string };

function normalize(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function toExpectedFormat(fragments: LineFragment[]): ExpectedFragment[] {
  return fragments.map(f => [
    f.startLine1, f.endLine1, f.startLine2, f.endLine2,
    f.startOffset1, f.endOffset1, f.startOffset2, f.endOffset2,
    f.innerFragments === null ? null : f.innerFragments.map(i => [i.startOffset1, i.endOffset1, i.startOffset2, i.endOffset2]),
  ]);
}

function run(text1: string, text2: string, ignore: IgnorePolicy, highlight: HighlightPolicy): Expected {
  try {
    return toExpectedFormat(compareTexts(text1, text2, ignore, highlight));
  }
  catch (e) {
    if (e instanceof DiffTooBigError) return { error: 'DiffTooBigException' };
    if (e instanceof Error) return { error: e.name };
    throw e;
  }
}

/** Returns null when equal, otherwise a description of the first difference. */
function firstDifference(expected: Expected, actual: Expected): string | null {
  const expectedIsError = !Array.isArray(expected);
  const actualIsError = !Array.isArray(actual);
  if (expectedIsError || actualIsError) {
    const e = JSON.stringify(expected);
    const a = JSON.stringify(actual);
    if (expectedIsError && actualIsError && e === a) return null;
    return `expected ${e.length > 200 ? e.slice(0, 200) + '...' : e}\n      actual   ${a.length > 200 ? a.slice(0, 200) + '...' : a}`;
  }

  const count = Math.max(expected.length, actual.length);
  for (let i = 0; i < count; i++) {
    const e = i < expected.length ? JSON.stringify(expected[i]) : '<missing>';
    const a = i < actual.length ? JSON.stringify(actual[i]) : '<missing>';
    if (e !== a) {
      return `fragment #${i} (expected ${expected.length} fragments, actual ${actual.length})\n      expected ${e}\n      actual   ${a}`;
    }
  }
  return null;
}

function main(): void {
  const args = process.argv.slice(2);
  const dirs = args.filter(a => !a.startsWith('--'));
  const maxReportArg = args.find(a => a.startsWith('--max-report='));
  const maxReport = maxReportArg ? Number(maxReportArg.split('=')[1]) : 20;
  const onlyArg = args.find(a => a.startsWith('--only='));
  const only = onlyArg ? onlyArg.split('=')[1] : null;
  if (dirs.length === 0) {
    console.error('Usage: node test/engine/golden.test.ts <cases-dir> [<cases-dir>...] [--max-report=N] [--only=<part of a case name>]');
    process.exit(2);
  }

  let totalCases = 0;
  let totalCombos = 0;
  let totalMismatches = 0;
  let totalFailedCases = 0;
  let reported = 0;
  const mismatchesPerCombo = new Map<string, number>();
  const startedAll = performance.now();
  let slowest = { ms: 0, name: '', combo: '' };
  const caseTimes: Array<{ ms: number; name: string }> = [];

  for (const root of dirs) {
    let cases = 0;
    let combos = 0;
    let mismatches = 0;
    let skipped = 0;
    const started = performance.now();

    const names = readdirSync(root)
      .filter(name => statSync(join(root, name)).isDirectory() && (only === null || name.includes(only)))
      .sort();
    for (const name of names) {
      const dir = join(root, name);
      const fileA = join(dir, 'a.txt');
      const fileB = join(dir, 'b.txt');
      const fileExpected = join(dir, 'expected.json');
      if (!existsSync(fileA) || !existsSync(fileB)) continue;
      if (!existsSync(fileExpected)) {
        skipped++;
        console.log(`SKIP ${dir}: no expected.json (run the reference runner first)`);
        continue;
      }

      const text1 = normalize(readFileSync(fileA).toString('utf8'));
      const text2 = normalize(readFileSync(fileB).toString('utf8'));
      const expectedAll = JSON.parse(readFileSync(fileExpected, 'utf8')) as Record<string, Expected>;

      cases++;
      let caseFailed = false;
      const caseStarted = performance.now();
      for (const ignore of IGNORE) {
        for (const highlight of HIGHLIGHT) {
          const combo = `${ignore}/${highlight}`;
          combos++;

          const t0 = performance.now();
          const actual = run(text1, text2, ignore, highlight);
          const ms = performance.now() - t0;
          if (ms > slowest.ms) slowest = { ms, name: dir, combo };

          const expected = expectedAll[combo];
          const difference = expected === undefined ? 'combination is missing in expected.json' : firstDifference(expected, actual);
          if (difference !== null) {
            mismatches++;
            caseFailed = true;
            mismatchesPerCombo.set(combo, (mismatchesPerCombo.get(combo) ?? 0) + 1);
            if (reported < maxReport) {
              reported++;
              console.log(`MISMATCH ${dir} [${combo}]\n      ${difference}`);
            }
          }
        }
      }
      const caseMs = performance.now() - caseStarted;
      caseTimes.push({ ms: caseMs, name: dir });
      if (caseFailed) totalFailedCases++;
    }

    const seconds = ((performance.now() - started) / 1000).toFixed(2);
    console.log(`${root}: ${cases} cases x ${IGNORE.length * HIGHLIGHT.length} combinations = ${combos} comparisons, ` +
                `${mismatches} mismatches${skipped > 0 ? `, ${skipped} skipped` : ''}, ${seconds} s`);
    totalCases += cases;
    totalCombos += combos;
    totalMismatches += mismatches;
  }

  const seconds = ((performance.now() - startedAll) / 1000).toFixed(2);
  console.log(`TOTAL: ${totalCases} cases, ${totalCombos} comparisons, ${totalMismatches} mismatches in ${totalFailedCases} cases, ${seconds} s`);
  console.log(`slowest single diff: ${slowest.ms.toFixed(1)} ms (${slowest.name} [${slowest.combo}])`);
  console.log('slowest cases (all 16 combinations):');
  for (const c of caseTimes.sort((x, y) => y.ms - x.ms).slice(0, 5)) console.log(`  ${c.ms.toFixed(1)} ms  ${c.name}`);
  if (mismatchesPerCombo.size > 0) {
    console.log('mismatches per combination:');
    for (const [combo, count] of [...mismatchesPerCombo].sort()) console.log(`  ${combo}: ${count}`);
  }
  if (totalCases === 0) {
    console.error('No cases found.');
    process.exit(2);
  }
  process.exit(totalMismatches === 0 ? 0 : 1);
}

main();
