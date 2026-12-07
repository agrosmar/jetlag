import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import * as git from './git.ts';
import type { FileChange, GitApi, GitRepository } from './git.ts';
import { changeKey } from './changes.ts';
import type { ChangesModel } from './changes.ts';
import { DiffPanel } from './diffPanel.ts';
import type { DiffSpec } from './diffPanel.ts';
import { PushPanel } from './pushPanel.ts';
import { notifyError, notifyInfo, notifyWarning, plural } from './notify.ts';

/** IntelliJ's title for the editable local side (DiffBundle: merge.version.title.current). */
const CURRENT_VERSION = 'Current version';

export class Actions {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly api: GitApi,
    private readonly model: ChangesModel,
  ) {}

  // ---------- helpers ----------

  async shortHead(root: string): Promise<string | undefined> {
    const out = (await git.exec(root, ['rev-parse', '--short=8', 'HEAD'], { allowFail: true })).trim();
    return out || undefined;
  }

  /** Resource the command applies to: explorer selection, active editor, or the file open in the diff panel. */
  targetUri(arg?: unknown): vscode.Uri | undefined {
    if (arg instanceof vscode.Uri) return arg;
    const editor = vscode.window.activeTextEditor;
    if (editor && editor.document.uri.scheme === 'file') return editor.document.uri;
    const spec = DiffPanel.current?.spec;
    if (spec) return vscode.Uri.file(path.join(spec.root, spec.path));
    return undefined;
  }

  async pickRepo(arg?: unknown): Promise<GitRepository | undefined> {
    const uri = this.targetUri(arg);
    if (uri) {
      const repo = this.api.getRepository(uri);
      if (repo) return repo;
    }
    return this.pickProject();
  }

  /** The only repository of the project, or the one the user picks. */
  async pickProject(): Promise<GitRepository | undefined> {
    const repos = this.api.repositories;
    if (repos.length === 0) {
      void vscode.window.showWarningMessage('No Git repository is open.');
      return undefined;
    }
    if (repos.length === 1) return repos[0];
    const pick = await vscode.window.showQuickPick(repos.map(r => ({ label: path.basename(r.rootUri.fsPath), description: r.rootUri.fsPath, repo: r })), { placeHolder: 'Select repository' });
    return pick?.repo;
  }

  private async localSpec(change: FileChange): Promise<DiffSpec> {
    const head = await this.shortHead(change.root);
    const exists = change.status !== 'deleted';
    const hasBase = change.status !== 'added' && change.status !== 'unversioned' && head !== undefined;
    return {
      root: change.root,
      path: change.path,
      leftRev: hasBase ? 'HEAD' : undefined,
      rightWorkingTree: exists,
      leftTitle: hasBase ? head! : '',
      rightTitle: exists ? CURRENT_VERSION : '',
      localChanges: true,
      inChangesList: true,
    };
  }

  private orderedChanges(): FileChange[] {
    return this.model.repos.flatMap(r => r.changes.filter(c => c.status !== 'unversioned')).concat(this.model.repos.flatMap(r => r.changes.filter(c => c.status === 'unversioned')));
  }

  /**
   * Keeps an open diff of local changes in step with the changes list: when the shown file is no longer changed
   * (committed, rolled back) the next change takes its place, and the diff closes when nothing is left.
   */
  async syncLocalDiff(): Promise<void> {
    const panel = DiffPanel.current;
    const spec = panel?.spec;
    if (!panel || !spec?.inChangesList) return;
    const all = this.orderedChanges();
    if (all.length === 0) {
      panel.close();
      return;
    }
    const specs = await Promise.all(all.map(c => this.localSpec(c)));
    if (DiffPanel.current !== panel || panel.spec !== spec) return;
    const index = all.findIndex(c => c.root === spec.root && c.path === spec.path);
    if (index >= 0) panel.replaceSpecs(specs, index);
    else DiffPanel.show(this.context, specs, Math.min(panel.currentIndex, specs.length - 1), true);
  }

  // ---------- diff ----------

  /** Opens the diff of a local change; the other local changes are reachable with prev/next file. */
  async showLocalDiff(change: FileChange, preserveFocus = false): Promise<void> {
    const all = this.orderedChanges();
    const list = all.some(c => changeKey(c) === changeKey(change)) ? all : [change];
    const specs = await Promise.all(list.map(c => this.localSpec(c)));
    const index = list.findIndex(c => changeKey(c) === changeKey(change));
    DiffPanel.show(this.context, specs, Math.max(0, index), preserveFocus);
  }

  /** Ctrl+D on a file: compare with the same repository version. */
  async showDiff(arg?: unknown): Promise<void> {
    const uri = this.targetUri(arg);
    if (!uri) return;
    const repo = this.api.getRepository(uri);
    if (!repo) {
      void vscode.window.showWarningMessage('The file is not under Git.');
      return;
    }
    const root = repo.rootUri.fsPath;
    const rel = git.toRel(root, uri.fsPath);
    if (await isDirectory(uri)) {
      const under = this.changesUnder([uri]).filter(c => c.status !== 'unversioned');
      if (under.length === 0) { notifyInfo('No local changes here.'); return; }
      return this.showLocalDiff(under[0]);
    }
    const change = this.model.find(changeKey({ root, path: rel }));
    if (change) return this.showLocalDiff(change);
    const head = await this.shortHead(root);
    DiffPanel.show(this.context, [{ root, path: rel, leftRev: 'HEAD', rightWorkingTree: true, leftTitle: head ?? 'HEAD', rightTitle: CURRENT_VERSION, localChanges: true }], 0);
  }

  async compareWithBranch(arg?: unknown): Promise<void> {
    const repo = await this.pickRepo(arg);
    if (!repo) return;
    const root = repo.rootUri.fsPath;
    const refs = await git.listRefs(root);
    const items: (vscode.QuickPickItem & { ref?: string })[] = [];
    const section = (label: string, kind: git.Ref['kind']) => {
      const list = refs.filter(r => r.kind === kind && !r.current);
      if (list.length === 0) return;
      items.push({ label, kind: vscode.QuickPickItemKind.Separator });
      for (const r of list) items.push({ label: r.name, ref: r.name });
    };
    section('Local Branches', 'local');
    section('Remote Branches', 'remote');
    section('Tags', 'tag');
    const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Select branch or tag to compare with', matchOnDescription: true });
    if (!pick?.ref) return;
    await this.compareWithRef(root, pick.ref, pick.ref, this.targetUri(arg));
  }

  /** Working tree against `rev`: a single file opens directly, a folder or the project lists the changed files first. */
  async compareWithRef(root: string, rev: string, title: string, uri: vscode.Uri | undefined): Promise<void> {
    const rel = uri ? git.toRel(root, uri.fsPath) : '';
    const isFile = !!uri && rel !== '' && (await fs.promises.stat(uri.fsPath).then(s => s.isFile(), () => true));
    if (isFile) {
      const exists = await fs.promises.stat(uri!.fsPath).then(() => true, () => false);
      DiffPanel.show(this.context, [{ root, path: rel, leftRev: rev, rightWorkingTree: exists, leftTitle: title, rightTitle: exists ? CURRENT_VERSION : '' }], 0);
      return;
    }
    const args = ['diff', '--name-status', '-z', '--no-renames', rev, '--'];
    if (rel) args.push(rel);
    const out = await git.exec(root, args);
    const parts = out.split('\0').filter(s => s.length > 0);
    const files: { status: string; path: string }[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) files.push({ status: parts[i], path: parts[i + 1] });
    if (files.length === 0) {
      void vscode.window.showInformationMessage(`No differences with ${title}.`);
      return;
    }
    const specs: DiffSpec[] = files.map(f => ({
      root,
      path: f.path,
      leftRev: f.status === 'A' ? undefined : rev,
      rightWorkingTree: f.status !== 'D',
      leftTitle: f.status === 'A' ? '' : title,
      rightTitle: f.status === 'D' ? '' : CURRENT_VERSION,
    }));
    const letter: Record<string, string> = { A: 'added', D: 'deleted', M: 'modified', T: 'modified' };
    const pick = await vscode.window.showQuickPick(
      files.map((f, i) => ({ label: path.posix.basename(f.path), description: path.posix.dirname(f.path) === '.' ? '' : path.posix.dirname(f.path), detail: letter[f.status] ?? f.status, index: i })),
      { placeHolder: `${files.length} file${files.length === 1 ? '' : 's'} differ from ${title}`, matchOnDescription: true });
    if (pick) DiffPanel.show(this.context, specs, pick.index);
  }

  private async pickRevision(root: string, rel: string, placeHolder: string): Promise<git.LogEntry | undefined> {
    const log = await git.fileLog(root, rel);
    if (log.length === 0) {
      void vscode.window.showInformationMessage('No history for this file.');
      return undefined;
    }
    const pick = await vscode.window.showQuickPick(
      log.map(e => ({ label: e.subject, description: `${e.shortHash}  ${e.author}  ${e.date}`, entry: e })),
      { placeHolder, matchOnDescription: true });
    return pick?.entry;
  }

  fileTarget(arg?: unknown): { root: string; rel: string } | undefined {
    const uri = this.targetUri(arg);
    const repo = uri ? this.api.getRepository(uri) : undefined;
    if (!uri || !repo) {
      void vscode.window.showWarningMessage('Select a file that is under Git.');
      return undefined;
    }
    return { root: repo.rootUri.fsPath, rel: git.toRel(repo.rootUri.fsPath, uri.fsPath) };
  }

  async compareWithRevision(arg?: unknown): Promise<void> {
    const t = this.fileTarget(arg);
    if (!t) return;
    const uri = vscode.Uri.file(path.join(t.root, t.rel));
    if (await isDirectory(uri)) {
      const entry = await this.pickLogEntry(await git.dirLog(t.root, t.rel), 'Select revision to compare with');
      if (entry) await this.compareWithRef(t.root, entry.hash, entry.shortHash, uri);
      return;
    }
    const entry = await this.pickRevision(t.root, t.rel, 'Select revision to compare with');
    if (!entry) return;
    const exists = await fs.promises.stat(path.join(t.root, t.rel)).then(() => true, () => false);
    DiffPanel.show(this.context, [{ root: t.root, path: t.rel, leftPath: entry.path, leftRev: entry.hash, rightWorkingTree: exists, leftTitle: entry.shortHash, rightTitle: exists ? CURRENT_VERSION : '' }], 0);
  }

  private async pickLogEntry(log: git.LogEntry[], placeHolder: string): Promise<git.LogEntry | undefined> {
    if (log.length === 0) {
      notifyInfo('No history here.');
      return undefined;
    }
    const pick = await vscode.window.showQuickPick(
      log.map(e => ({ label: e.subject, description: `${e.shortHash}  ${e.author}  ${e.date}`, entry: e })),
      { placeHolder, matchOnDescription: true });
    return pick?.entry;
  }

  /** History of a file, or of a directory / the whole project: picking a commit shows what it changed there. */
  async showHistory(arg?: unknown): Promise<void> {
    const t = this.fileTarget(arg);
    if (!t) return;
    if (await isDirectory(vscode.Uri.file(path.join(t.root, t.rel)))) {
      const where = t.rel === '' ? path.basename(t.root) : path.posix.basename(t.rel);
      const entry = await this.pickLogEntry(await git.dirLog(t.root, t.rel), `History of ${where}`);
      if (entry) await this.showCommit(t.root, entry, t.rel);
      return;
    }
    await this.showFileLog(t, await git.fileLog(t.root, t.rel), `History of ${path.posix.basename(t.rel)}`);
  }

  /** History of the selected lines of the active editor (`git log -L`). */
  async showHistoryForSelection(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    const t = editor ? this.fileTarget(editor.document.uri) : undefined;
    if (!editor || !t) return;
    const sel = editor.selection;
    const end = sel.end.character === 0 && sel.end.line > sel.start.line ? sel.end.line : sel.end.line + 1;
    await this.showFileLog(t, await git.lineLog(t.root, t.rel, sel.start.line + 1, end), `History of lines ${sel.start.line + 1}-${end} of ${path.posix.basename(t.rel)}`);
  }

  private async showFileLog(t: { root: string; rel: string }, log: git.LogEntry[], placeHolder: string): Promise<void> {
    if (log.length === 0) {
      notifyInfo('No history for this file.');
      return;
    }
    const specs: DiffSpec[] = log.map((e, i) => {
      const older = log[i + 1];
      return {
        root: t.root,
        path: e.path,
        leftPath: older?.path,
        leftRev: older ? older.hash : undefined,
        rightRev: e.hash,
        rightWorkingTree: false,
        leftTitle: older ? older.shortHash : '',
        rightTitle: e.shortHash,
      };
    });
    const pick = await vscode.window.showQuickPick(
      log.map((e, i) => ({ label: e.subject, description: `${e.shortHash}  ${e.author}  ${e.date}`, index: i })),
      { placeHolder, matchOnDescription: true });
    if (pick) DiffPanel.show(this.context, specs, pick.index);
  }

  /** Opens what a commit changed (under `rel`): one diff per file, reachable with prev/next file. */
  async showCommit(root: string, entry: { hash: string; shortHash: string }, rel = ''): Promise<void> {
    const files = await git.filesOfCommit(root, entry.hash, rel);
    if (files.length === 0) {
      notifyInfo(`Commit ${entry.shortHash} changed no files here.`);
      return;
    }
    DiffPanel.show(this.context, files.map(f => ({
      root,
      path: f.path,
      leftRev: f.status === 'A' ? undefined : `${entry.hash}^`,
      rightRev: f.status === 'D' ? undefined : entry.hash,
      rightWorkingTree: false,
      leftTitle: f.status === 'A' ? '' : `${entry.shortHash}^`,
      rightTitle: f.status === 'D' ? '' : entry.shortHash,
    })), 0);
  }

  /** Local changes in the given files and under the given directories. */
  changesUnder(uris: vscode.Uri[]): FileChange[] {
    const result = new Set<FileChange>();
    for (const uri of uris) {
      const repo = this.api.getRepository(uri);
      if (!repo) continue;
      const root = repo.rootUri.fsPath;
      const rel = git.toRel(root, uri.fsPath);
      for (const c of this.model.all()) {
        if (c.root === root && (rel === '' || c.path === rel || c.path.startsWith(`${rel}/`))) result.add(c);
      }
    }
    return [...result];
  }

  // ---------- rollback ----------

  async rollback(changes: FileChange[]): Promise<void> {
    const tracked = changes.filter(c => c.status !== 'unversioned');
    if (tracked.length === 0) {
      void vscode.window.showInformationMessage('Nothing to roll back.');
      return;
    }
    const names = tracked.slice(0, 12).map(c => c.path).join('\n') + (tracked.length > 12 ? `\n… and ${tracked.length - 12} more` : '');
    const answer = await vscode.window.showWarningMessage(
      `Rollback ${tracked.length} file${tracked.length === 1 ? '' : 's'}?`,
      { modal: true, detail: `${names}\n\nLocal changes in these files will be lost.` },
      'Rollback');
    if (answer !== 'Rollback') return;
    const byRoot = new Map<string, FileChange[]>();
    for (const c of tracked) byRoot.set(c.root, [...(byRoot.get(c.root) ?? []), c]);
    try {
      for (const [root, files] of byRoot) await git.rollback(root, files);
    } catch (e) {
      notifyError(`Rollback failed: ${(e as Error).message}`);
      await this.refreshGit();
      return;
    }
    await this.refreshGit();
    notifyInfo(`${plural(tracked.length, 'file')} rolled back`);
  }

  /** Ctrl+Alt+Z outside the commit window: roll back the current file, or everything under the selected directories. */
  async rollbackCurrent(arg?: unknown, all?: unknown): Promise<void> {
    const uris = selectedUris(arg, all);
    if (uris.length === 0) {
      const uri = this.targetUri(arg);
      if (uri) uris.push(uri);
    }
    const changes = this.changesUnder(uris).filter(c => c.status !== 'unversioned');
    if (changes.length === 0) {
      notifyInfo('No changes to roll back here.');
      return;
    }
    await this.rollback(changes);
  }

  async refreshGit(): Promise<void> {
    await Promise.all(this.api.repositories.map(r => r.status().catch(() => undefined)));
    await this.model.refresh();
  }

  // ---------- remote ----------

  /** Opens the Push Commits window; the push itself is started from there. */
  async push(): Promise<void> {
    if (this.api.repositories.length === 0) {
      void vscode.window.showWarningMessage('No Git repository is open.');
      return;
    }
    PushPanel.show(this.context, this.api, () => this.refreshGit());
  }

  async update(): Promise<void> {
    const repos = this.api.repositories;
    if (repos.length === 0) return;
    const last = this.context.globalState.get<string>('jetlag.updateMethod', 'merge');
    const options = [
      { label: 'Merge incoming changes into the current branch', method: 'merge' },
      { label: 'Rebase the current branch on top of incoming changes', method: 'rebase' },
    ];
    options.sort((a, b) => (a.method === last ? -1 : 0) - (b.method === last ? -1 : 0));
    const pick = await vscode.window.showQuickPick(options, { title: 'Update Project', placeHolder: 'Update method' });
    if (!pick) return;
    await this.context.globalState.update('jetlag.updateMethod', pick.method);
    const head = (root: string) => git.exec(root, ['rev-parse', '-q', '--verify', 'HEAD'], { allowFail: true }).then(s => s.trim());
    let commits = 0;
    let files = 0;
    let updated = 0;
    let skipped = 0;
    let unfinished = false;
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Updating project…' }, async () => {
      for (const repo of repos) {
        if (!repo.state.HEAD?.upstream) { skipped++; continue; }
        const root = repo.rootUri.fsPath;
        const before = await head(root);
        await vscode.commands.executeCommand(pick.method === 'rebase' ? 'git.pullRebase' : 'git.pull', repo.rootUri);
        const after = await head(root);
        // A merge or rebase that stopped on conflicts is reported by the conflicts notification.
        if ((await git.status(root)).some(c => c.status === 'conflict') || await git.isMerging(root)) { unfinished = true; continue; }
        if (!before || before === after) continue;
        updated++;
        commits += Number((await git.exec(root, ['rev-list', '--count', `${before}..${after}`], { allowFail: true })).trim()) || 0;
        files += (await git.exec(root, ['diff', '--name-only', before, after], { allowFail: true })).split('\n').filter(Boolean).length;
      }
    });
    await this.refreshGit();
    if (unfinished) return;
    if (skipped === repos.length) notifyWarning('Update skipped: the current branch does not track a remote branch. Push it first.');
    else if (updated === 0) notifyInfo('All files are up to date');
    else notifyInfo(`${plural(files, 'file')} updated in ${plural(commits, 'commit')}`);
  }

  async fetch(): Promise<void> {
    const repos = this.api.repositories;
    if (repos.length === 0) return;
    const failures: string[] = [];
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Fetching…' }, async () => {
      for (const repo of repos) {
        try { await repo.fetch(); } catch (e) { failures.push(git.gitErrorText(e)); }
      }
    });
    if (failures.length > 0) {
      notifyError(`Fetch failed: ${failures.join(' | ')}`);
      return;
    }
    let incoming = 0;
    for (const repo of repos) {
      incoming += Number((await git.exec(repo.rootUri.fsPath, ['rev-list', '--count', 'HEAD..@{u}'], { allowFail: true })).trim()) || 0;
    }
    if (incoming > 0) notifyInfo(`Fetch successful: ${plural(incoming, 'incoming commit')}`, { 'Update Project': () => this.update() });
    else notifyInfo('Fetch successful: no incoming commits');
  }

  async showLog(): Promise<void> {
    const commands = await vscode.commands.getCommands(true);
    for (const candidate of ['git-graph.view', 'workbench.scm.history.focus', 'workbench.view.scm']) {
      if (commands.includes(candidate)) {
        await vscode.commands.executeCommand(candidate);
        return;
      }
    }
  }
}

/** Explorer commands get the clicked resource and the whole selection. */
export function selectedUris(arg?: unknown, all?: unknown): vscode.Uri[] {
  if (Array.isArray(all) && all.length > 0 && all.every(u => u instanceof vscode.Uri)) return all as vscode.Uri[];
  return arg instanceof vscode.Uri ? [arg] : [];
}

export function isDirectory(uri: vscode.Uri): Promise<boolean> {
  return fs.promises.stat(uri.fsPath).then(st => st.isDirectory(), () => false);
}
