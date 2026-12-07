import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

/** Minimal slice of the built-in git extension API (vscode.git, API version 1). */
export interface GitRepository {
  readonly rootUri: vscode.Uri;
  readonly state: {
    readonly HEAD?: { name?: string; commit?: string; upstream?: { remote: string; name: string }; ahead?: number; behind?: number };
    readonly remotes: { name: string; fetchUrl?: string; pushUrl?: string }[];
    readonly onDidChange: vscode.Event<void>;
  };
  status(): Promise<void>;
  fetch(remote?: string, ref?: string): Promise<void>;
  /** `force`: the git extension's ForcePushMode (1 = --force-with-lease). */
  push(remoteName?: string, branchName?: string, setUpstream?: boolean, force?: number): Promise<void>;
}

export interface GitApi {
  readonly git: { readonly path: string };
  readonly repositories: GitRepository[];
  readonly onDidOpenRepository: vscode.Event<GitRepository>;
  readonly onDidCloseRepository: vscode.Event<GitRepository>;
  getRepository(uri: vscode.Uri): GitRepository | null;
  /** Uri of a file's content at a revision (read-only document of the git extension). */
  toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
}

export type ChangeStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'unversioned' | 'conflict';

export interface FileChange {
  /** Repository root (fs path). */
  root: string;
  /** Path relative to the root, forward slashes. */
  path: string;
  /** Original path for renames. */
  origPath?: string;
  status: ChangeStatus;
}

let api: GitApi | undefined;

export async function getGitApi(): Promise<GitApi> {
  if (api) return api;
  const ext = vscode.extensions.getExtension('vscode.git');
  if (!ext) throw new Error('The built-in Git extension (vscode.git) is not available.');
  const exports = ext.isActive ? ext.exports : await ext.activate();
  api = exports.getAPI(1) as GitApi;
  return api;
}

export class GitError extends Error {
  constructor(message: string, readonly stderr: string, readonly code: number | null) {
    super(message);
  }
}

interface ExecOptions {
  stdin?: string | Buffer;
  /** Do not throw on a non-zero exit code. */
  allowFail?: boolean;
}

export function execBuffer(cwd: string, args: string[], options: ExecOptions = {}): Promise<{ stdout: Buffer; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const gitPath = api?.git.path || 'git';
    const child = cp.spawn(gitPath, args, {
      cwd,
      windowsHide: true,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' },
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', d => out.push(d));
    child.stderr.on('data', d => err.push(d));
    child.on('error', reject);
    child.on('close', code => {
      const stderr = Buffer.concat(err).toString('utf8');
      if (code !== 0 && !options.allowFail) {
        reject(new GitError(stderr.trim() || `git ${args[0]} failed with exit code ${code}`, stderr, code));
      } else {
        resolve({ stdout: Buffer.concat(out), stderr, code });
      }
    });
    if (options.stdin !== undefined) child.stdin.end(options.stdin);
    else child.stdin.end();
  });
}

export async function exec(cwd: string, args: string[], options: ExecOptions = {}): Promise<string> {
  return (await execBuffer(cwd, args, options)).stdout.toString('utf8');
}

/** Working tree vs HEAD, the way IntelliJ's Local Changes sees it (the index is ignored). */
export async function status(root: string): Promise<FileChange[]> {
  const out = await exec(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']);
  const result: FileChange[] = [];
  const untracked = new Set<string>();
  const entries = out.split('\0');
  for (const entry of entries) {
    if (entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const p = entry.substring(3);
    if (x === '!' ) continue;
    if (x === '?') {
      untracked.add(p);
      result.push({ root, path: p, status: 'unversioned' });
      continue;
    }
    let st: ChangeStatus;
    if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) st = 'conflict';
    else if (x === 'A' || y === 'A') {
      if (y === 'D') continue; // added to the index and removed again: nothing against HEAD
      st = 'added';
    }
    else if (x === 'D' || y === 'D') st = 'deleted';
    else st = 'modified';
    result.push({ root, path: p, status: st });
  }
  // "D  path" + "?? path" (deleted in the index, file exists again): it is a modification against HEAD
  return result.filter(c => !(c.status === 'deleted' && untracked.has(c.path))).map(c =>
    c.status === 'unversioned' && result.some(o => o.path === c.path && o.status === 'deleted') ? { ...c, status: 'modified' as ChangeStatus } : c);
}

/** File content at a revision, or undefined when the file does not exist there. */
export async function showFile(root: string, rev: string, relPath: string): Promise<Buffer | undefined> {
  const r = await execBuffer(root, ['show', `${rev}:${relPath}`], { allowFail: true });
  return r.code === 0 ? r.stdout : undefined;
}

export async function isMerging(root: string): Promise<boolean> {
  const r = await execBuffer(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { allowFail: true });
  return r.code === 0;
}

function nulList(paths: string[]): string {
  return paths.join('\0') + '\0';
}

export async function addPaths(root: string, paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  await exec(root, ['add', '--pathspec-from-file=-', '--pathspec-file-nul'], { stdin: nulList(paths) });
}

/**
 * Commits exactly the given files (their working tree state), like IntelliJ's commit of checked files.
 * Returns the short hash of the new commit.
 */
export async function commitFiles(root: string, files: FileChange[], message: string, amend: boolean): Promise<string> {
  const msgFile = path.join(os.tmpdir(), `jetlag-msg-${process.pid}-${Date.now()}.txt`);
  await fs.promises.writeFile(msgFile, message, 'utf8');
  try {
    const unversioned = files.filter(f => f.status === 'unversioned').map(f => f.path);
    await addPaths(root, unversioned);

    const paths = files.map(f => f.path);
    const args = ['commit', '-F', msgFile, '--cleanup=strip'];
    if (amend) args.push('--amend');

    if (await isMerging(root)) {
      // A partial commit is not possible during a merge: stage the selection and conclude the merge.
      await exec(root, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { stdin: nulList(paths) });
      await exec(root, args);
    } else if (paths.length > 0) {
      await exec(root, [...args, '--only', '--pathspec-from-file=-', '--pathspec-file-nul'], { stdin: nulList(paths) });
    } else {
      await exec(root, [...args, '--only']); // amend the message only
    }
    return (await exec(root, ['rev-parse', '--short', 'HEAD'])).trim();
  } finally {
    fs.promises.unlink(msgFile).catch(() => undefined);
  }
}

/** Restores files to HEAD. Added files are only un-added (the local copy stays, as IntelliJ's default). */
export async function rollback(root: string, files: FileChange[]): Promise<void> {
  const restore = files.filter(f => f.status === 'modified' || f.status === 'deleted' || f.status === 'conflict' || f.status === 'renamed').map(f => f.path);
  const unadd = files.filter(f => f.status === 'added').map(f => f.path);
  if (restore.length > 0) {
    await exec(root, ['restore', '--source=HEAD', '--staged', '--worktree', '--pathspec-from-file=-', '--pathspec-file-nul'], { stdin: nulList(restore) });
  }
  if (unadd.length > 0) {
    await exec(root, ['rm', '--cached', '-q', '--ignore-unmatch', '--pathspec-from-file=-', '--pathspec-file-nul'], { stdin: nulList(unadd) });
  }
}

export interface Ref { name: string; kind: 'local' | 'remote' | 'tag'; current: boolean }

export async function listRefs(root: string): Promise<Ref[]> {
  const out = await exec(root, ['for-each-ref', '--format=%(HEAD)%09%(refname)%09%(refname:short)', '--sort=-committerdate', 'refs/heads', 'refs/remotes', 'refs/tags']);
  const refs: Ref[] = [];
  for (const line of out.split('\n')) {
    const [head, full, short] = line.split('\t');
    if (!full || full.endsWith('/HEAD')) continue;
    const kind = full.startsWith('refs/heads/') ? 'local' : full.startsWith('refs/remotes/') ? 'remote' : 'tag';
    refs.push({ name: short, kind, current: head === '*' });
  }
  return refs;
}

export interface LogEntry { hash: string; shortHash: string; author: string; date: string; subject: string; path: string }

/** History of one file, following renames; `path` is the file's path at that commit. */
export async function fileLog(root: string, relPath: string, limit = 300): Promise<LogEntry[]> {
  const out = await exec(root, ['log', '--follow', `-n${limit}`, '--name-only', '--format=%x01%H%x1f%h%x1f%an%x1f%ad%x1f%s', '--date=format:%Y-%m-%d %H:%M', '--', relPath]);
  const entries: LogEntry[] = [];
  for (const chunk of out.split('\x01').slice(1)) {
    const lines = chunk.split('\n');
    const [hash, shortHash, author, date, subject] = lines[0].split('\x1f');
    const p = lines.slice(1).map(s => s.trim()).find(s => s.length > 0) || relPath;
    entries.push({ hash, shortHash, author, date, subject, path: p });
  }
  return entries;
}

const LOG_FORMAT = ['--format=%x01%H%x1f%h%x1f%an%x1f%ad%x1f%s', '--date=format:%Y-%m-%d %H:%M'];

/** A log without file names: every entry gets `relPath` as its path. Used for directories and line ranges. */
async function plainLog(root: string, relPath: string, args: string[]): Promise<LogEntry[]> {
  const out = await exec(root, ['log', ...LOG_FORMAT, ...args], { allowFail: true });
  return out.split('\x01').slice(1).map(chunk => {
    const [hash, shortHash, author, date, subject] = chunk.split('\n')[0].split('\x1f');
    return { hash, shortHash, author, date, subject, path: relPath };
  });
}

/** Commits that touched a directory ('' = the whole repository). */
export function dirLog(root: string, relPath: string, limit = 300): Promise<LogEntry[]> {
  return plainLog(root, relPath, [`-n${limit}`, '--', relPath || '.']);
}

/** Commits that touched the given lines (1-based, inclusive) of a file: `git log -L`. */
export function lineLog(root: string, relPath: string, start: number, end: number, limit = 300): Promise<LogEntry[]> {
  return plainLog(root, relPath, [`-n${limit}`, '-s', `-L${start},${end}:${relPath}`]);
}

/** Files a commit changed (against its first parent), optionally only under a directory. */
export async function filesOfCommit(root: string, hash: string, relPath = ''): Promise<PushFile[]> {
  const out = await exec(root, ['-c', 'core.quotePath=false', 'diff-tree', '--root', '--no-commit-id', '--name-status', '-r', '--no-renames', '-m', '--first-parent',
    hash, '--', relPath || '.'], { allowFail: true });
  const files: PushFile[] = [];
  for (const line of out.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab <= 0) continue;
    files.push({ status: line[0] === 'A' ? 'A' : line[0] === 'D' ? 'D' : 'M', path: unquotePath(line.substring(tab + 1)) });
  }
  return files;
}

export interface BranchInfo {
  name: string;
  kind: 'local' | 'remote';
  current: boolean;
  /** Tracked branch, `origin/main`. */
  upstream: string;
  /** `ahead 1, behind 2`, or `gone` when the tracked branch was deleted. */
  track: string;
}

export async function listBranches(root: string): Promise<BranchInfo[]> {
  const out = await exec(root, ['for-each-ref', '--sort=-committerdate',
    '--format=%(HEAD)%09%(refname)%09%(refname:short)%09%(upstream:short)%09%(upstream:track,nobracket)', 'refs/heads', 'refs/remotes']);
  const branches: BranchInfo[] = [];
  for (const line of out.split('\n')) {
    const [head, full, short, upstream, track] = line.split('\t');
    if (!full || full.endsWith('/HEAD')) continue;
    branches.push({ name: short, kind: full.startsWith('refs/heads/') ? 'local' : 'remote', current: head === '*', upstream: upstream ?? '', track: track ?? '' });
  }
  return branches;
}

export interface OngoingOperation { merging: boolean; rebasing: boolean; reverting: boolean; cherryPicking: boolean }

/** Which multi-step git operation is waiting to be continued or aborted. */
export async function ongoingOperation(root: string): Promise<OngoingOperation> {
  const dir = (await exec(root, ['rev-parse', '--absolute-git-dir'], { allowFail: true })).trim();
  const has = (name: string) => dir !== '' && fs.existsSync(path.join(dir, name));
  return { merging: has('MERGE_HEAD'), rebasing: has('rebase-merge') || has('rebase-apply'), reverting: has('REVERT_HEAD'), cherryPicking: has('CHERRY_PICK_HEAD') };
}

export async function isValidBranchName(root: string, name: string): Promise<boolean> {
  if (name.trim() === '' || name.startsWith('-')) return false;
  return (await execBuffer(root, ['check-ref-format', '--branch', name], { allowFail: true })).code === 0;
}

export interface PushFile { status: 'A' | 'M' | 'D'; path: string }
export interface PushCommit { hash: string; shortHash: string; author: string; date: string; subject: string; files: PushFile[] }

export interface OutgoingInfo {
  /** Current branch; undefined on a detached HEAD. */
  branch: string | undefined;
  remotes: string[];
  /** Where the push goes: the tracked branch, or `origin/<branch>` for a branch that tracks nothing yet. */
  remote: string | undefined;
  target: string | undefined;
  /** `remote/branch` the current branch tracks. */
  upstream: string | undefined;
  /** The target branch does not exist on the remote yet. */
  isNew: boolean;
  /** Newest first, each with the files it changed. */
  commits: PushCommit[];
  /** There are more commits than the ones listed. */
  more: boolean;
}

const OUTGOING_LIMIT = 200;

/** Git prints paths with special characters as a quoted C string. */
function unquotePath(p: string): string {
  if (!p.startsWith('"') || !p.endsWith('"')) return p;
  return p.slice(1, -1).replace(/\\(.)/g, (_, ch: string) => (ch === 't' ? '\t' : ch === 'n' ? '\n' : ch));
}

/** Commits that a push would send. `override` replaces the tracked branch as the push target. */
export async function outgoing(root: string, override?: { remote: string; target: string }): Promise<OutgoingInfo> {
  const branch = (await exec(root, ['symbolic-ref', '--short', '-q', 'HEAD'], { allowFail: true })).trim() || undefined;
  const remotes = (await exec(root, ['remote'], { allowFail: true })).split('\n').map(s => s.trim()).filter(Boolean);
  let remote: string | undefined;
  let target: string | undefined;
  let upstream: string | undefined;
  if (branch) {
    const out = await exec(root, ['for-each-ref', '--format=%(upstream:remotename)%09%(upstream:remoteref)', `refs/heads/${branch}`], { allowFail: true });
    const [r, ref] = out.trim().split('\t');
    if (r && r !== '.' && ref?.startsWith('refs/heads/')) {
      remote = r;
      target = ref.substring('refs/heads/'.length);
      upstream = `${remote}/${target}`;
    } else {
      remote = remotes.includes('origin') ? 'origin' : remotes[0];
      target = branch;
    }
    if (override && remotes.includes(override.remote)) ({ remote, target } = override);
  }

  let range = ['HEAD', '--not', '--remotes']; // new branch: everything no remote has yet
  let isNew = true;
  if (remote && target) {
    const ref = `refs/remotes/${remote}/${target}`;
    if ((await execBuffer(root, ['rev-parse', '-q', '--verify', ref], { allowFail: true })).code === 0) {
      range = [`${ref}..HEAD`];
      isNew = false;
    }
  }
  const args = ['-c', 'core.quotePath=false', 'log', '--format=%x01%H%x1f%h%x1f%an%x1f%ad%x1f%s', '--date=format:%Y-%m-%d %H:%M',
    '--name-status', '--no-renames', `-n${OUTGOING_LIMIT + 1}`];
  // A merge commit is shown with what it changed on the branch (git 2.31+; older versions list no files for merges).
  let res = await execBuffer(root, [...args, '--diff-merges=first-parent', ...range], { allowFail: true });
  if (res.code !== 0) res = await execBuffer(root, [...args, ...range], { allowFail: true });
  const commits: PushCommit[] = [];
  for (const chunk of res.stdout.toString('utf8').split('\x01').slice(1)) {
    const lines = chunk.split('\n');
    const [hash, shortHash, author, date, subject] = lines[0].split('\x1f');
    const files: PushFile[] = [];
    for (const line of lines.slice(1)) {
      const tab = line.indexOf('\t');
      if (tab <= 0) continue;
      const letter = line[0];
      files.push({ status: letter === 'A' ? 'A' : letter === 'D' ? 'D' : 'M', path: unquotePath(line.substring(tab + 1)) });
    }
    commits.push({ hash, shortHash, author, date, subject, files });
  }
  const more = commits.length > OUTGOING_LIMIT;
  return { branch, remotes, remote, target, upstream, isNew, commits: commits.slice(0, OUTGOING_LIMIT), more };
}

/** Short text of a failed git command, for a message. */
export function gitErrorText(e: unknown): string {
  const err = e as { stderr?: string; message?: string };
  const text = (err.stderr || err.message || String(e)).trim();
  return text.split('\n').filter(l => l.trim().length > 0).slice(-3).join(' ');
}

export function toRel(root: string, fsPath: string): string {
  return path.relative(root, fsPath).split(path.sep).join('/');
}

export function decodeText(buf: Buffer): { text: string; binary: boolean } {
  const probe = buf.subarray(0, 8000);
  if (probe.includes(0)) return { text: '', binary: true };
  let text = buf.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.substring(1);
  return { text, binary: false };
}
