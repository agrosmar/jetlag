// Integration test: starts the locally installed VS Code with its own profile, a temporary git repository
// as the workspace and this extension in development mode, then runs suite.cjs inside the extension host.
// Usage: node test/integration/run.mjs   (VSCODE_EXE = use this executable, VSCODE_TEST_VERSION = version to download)
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const extensionRoot = resolve(here, '..', '..');
// By default a separate VS Code build is downloaded into .vscode-test: an installed VS Code refuses to start a
// second instance while an update is pending, and the test must not touch the user's own profile anyway.
let exe = process.env.VSCODE_EXE;
if (!exe) {
  const { downloadAndUnzipVSCode } = await import('@vscode/test-electron');
  exe = await downloadAndUnzipVSCode({ version: process.env.VSCODE_TEST_VERSION || 'insiders', cachePath: join(extensionRoot, '.vscode-test') });
}
if (!existsSync(exe)) throw new Error(`VS Code not found at ${exe}`);

const work = mkdtempSync(join(tmpdir(), 'jetlag-it-'));
const repo = join(work, 'repo');
mkdirSync(join(repo, 'sub'), { recursive: true });
const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });

const base = ['locals {', '  name = "a"', '  size = 1', '}', '', 'resource "x" "y" {', '  count = 1', '}', ''];
writeFileSync(join(repo, 'main.tf'), base.join('\n'));
writeFileSync(join(repo, 'old.txt'), 'to be deleted\n');
writeFileSync(join(repo, 'sub', 'nested.tf'), 'nested = 1\n');
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'Integration Test');
git('config', 'user.email', 'test@example.invalid');
git('config', 'commit.gpgsign', 'false');
git('config', 'core.autocrlf', 'false');
git('add', '-A');
git('commit', '-q', '-m', 'initial');

// Local changes: two changed blocks in main.tf, a nested change, a deleted file and an unversioned file.
const changed = base.slice();
changed[1] = '  name = "b"';
changed.splice(7, 0, '  extra = true');
writeFileSync(join(repo, 'main.tf'), changed.join('\n'));
writeFileSync(join(repo, 'sub', 'nested.tf'), 'nested = 2\n');
rmSync(join(repo, 'old.txt'));
writeFileSync(join(repo, 'new file.txt'), 'brand new\n');

const out = join(work, 'result.json');
const env = { ...process.env, IDEA_GIT_TEST_OUT: out };
for (const k of Object.keys(env)) if (k === 'ELECTRON_RUN_AS_NODE' || k.startsWith('VSCODE_')) delete env[k];

const args = [
  repo,
  `--user-data-dir=${join(work, 'user-data')}`,
  `--extensions-dir=${join(work, 'extensions')}`,
  `--extensionDevelopmentPath=${extensionRoot}`,
  `--extensionTestsPath=${join(here, 'suite.cjs')}`,
  '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--disable-updates', '--new-window',
];
const child = spawn(exe, args, { env, stdio: 'inherit' });
const timer = setTimeout(() => { console.error('timeout, killing VS Code'); child.kill(); }, 180000);
child.on('exit', code => {
  clearTimeout(timer);
  const result = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : { ok: false, steps: [], error: 'no result file' };
  for (const s of result.steps) console.log('  ok  ' + s);
  if (result.error) console.log('  FAILED: ' + result.error);
  console.log(result.ok ? `PASSED (${result.steps.length} steps)` : `FAILED (VS Code exit code ${code})`);
  try { rmSync(work, { recursive: true, force: true }); } catch { /* files may still be locked for a moment */ }
  process.exit(result.ok ? 0 : 1);
});
