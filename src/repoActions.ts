import * as path from 'path';
import * as vscode from 'vscode';
import * as git from './git.ts';
import type { GitApi, GitRepository } from './git.ts';
import type { ChangesModel } from './changes.ts';
import type { Actions } from './actions.ts';
import { isDirectory, selectedUris } from './actions.ts';
import type { CommitViewProvider } from './commitView.ts';
import { notifyError, notifyInfo, notifyWarning, plural } from './notify.ts';

export type PullMethod = 'merge' | 'rebase' | 'ff-only' | 'no-ff' | 'squash';

const PULL_METHODS: { label: string; description: string; method: PullMethod }[] = [
  { label: 'Merge', description: 'merge the incoming changes into the current branch', method: 'merge' },
  { label: 'Rebase', description: '--rebase: put the local commits on top of the incoming changes', method: 'rebase' },
  { label: 'Fast-forward only', description: '--ff-only: refuse when a merge commit would be needed', method: 'ff-only' },
  { label: 'No fast-forward', description: '--no-ff: always create a merge commit', method: 'no-ff' },
  { label: 'Squash', description: '--squash: bring the changes in without committing', method: 'squash' },
];

type Item = vscode.QuickPickItem & { run?: () => unknown };

/**
 * The repository part of IntelliJ's Git menu (GitRepositoryActions in git4idea's plugin.xml) and the file actions
 * that go with it: pull, merge, rebase, branches, tags, reset, remotes, and the abort / continue actions of an
 * operation that stopped half-way.
 */
export class RepoActions {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly api: GitApi,
    private readonly model: ChangesModel,
    private readonly actions: Actions,
    private readonly commitView: CommitViewProvider,
  ) {}

  // ---------- helpers ----------

  private async head(root: string): Promise<string> {
    return (await git.exec(root, ['rev-parse', '-q', '--verify', 'HEAD'], { allowFail: true })).trim();
  }

  private async currentBranch(root: string): Promise<string> {
    return (await git.exec(root, ['symbolic-ref', '--short', '-q', 'HEAD'], { allowFail: true })).trim();
  }

  private async hasConflicts(root: string): Promise<boolean> {
    return (await git.status(root)).some(c => c.status === 'conflict');
  }

  /**
   * Runs a local git command with a progress indicator. A failure is reported, unless it left conflicts behind:
   * those get their own notification. Returns whether the command succeeded.
   */
  async run(root: string, title: string, args: string[]): Promise<boolean> {
    let ok = true;
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `${title}…` }, async () => {
      try {
        // No editor may pop up for a merge or rebase message: the default message is taken.
        await git.exec(root, ['-c', 'core.editor=true', ...args]);
      } catch (e) {
        ok = false;
        if (!(await this.hasConflicts(root))) notifyError(`${title} failed: ${git.gitErrorText(e)}`);
      }
    });
    await this.actions.refreshGit();
    return ok;
  }

  /** Says what an update brought in, like IntelliJ's "N files updated in M commits". */
  private async reportIncoming(root: string, before: string): Promise<void> {
    if (await this.hasConflicts(root)) return;
    const after = await this.head(root);
    if (!before || before === after) {
      notifyInfo('All files are up to date');
      return;
    }
    const commits = Number((await git.exec(root, ['rev-list', '--count', `${before}..${after}`], { allowFail: true })).trim()) || 0;
    const files = (await git.exec(root, ['diff', '--name-only', before, after], { allowFail: true })).split('\n').filter(Boolean).length;
    notifyInfo(`${plural(files, 'file')} updated in ${plural(commits, 'commit')}`);
  }

  private async pickBranch(root: string, placeHolder: string): Promise<git.BranchInfo | undefined> {
    const branches = (await git.listBranches(root)).filter(b => !b.current);
    if (branches.length === 0) {
      notifyInfo('There is no other branch.');
      return undefined;
    }
    const items: (vscode.QuickPickItem & { branch?: git.BranchInfo })[] = [];
    for (const [label, kind] of [['Local Branches', 'local'], ['Remote Branches', 'remote']] as const) {
      const list = branches.filter(b => b.kind === kind);
      if (list.length === 0) continue;
      items.push({ label, kind: vscode.QuickPickItemKind.Separator });
      for (const b of list) items.push({ label: b.name, description: b.upstream, branch: b });
    }
    return (await vscode.window.showQuickPick(items, { placeHolder, matchOnDescription: true }))?.branch;
  }

  private async askBranchName(root: string, title: string, value = ''): Promise<string | undefined> {
    const name = await vscode.window.showInputBox({
      title, value, prompt: 'Branch name',
      validateInput: async v => (v === '' || await git.isValidBranchName(root, v) ? undefined : 'Not a valid branch name'),
    });
    return name?.trim() || undefined;
  }

  private async confirm(message: string, detail: string, button: string): Promise<boolean> {
    return (await vscode.window.showWarningMessage(message, { modal: true, detail }, button)) === button;
  }

  private targets(arg?: unknown, all?: unknown): vscode.Uri[] {
    const uris = selectedUris(arg, all);
    if (uris.length === 0) {
      const uri = this.actions.targetUri(arg);
      if (uri) uris.push(uri);
    }
    return uris;
  }

  // ---------- file actions ----------

  /** Commit File… / Commit Directory…: checks exactly the changes under the selection and opens the commit window. */
  async commitSelection(arg?: unknown, all?: unknown): Promise<void> {
    const uris = this.targets(arg, all);
    const changes = this.actions.changesUnder(uris);
    if (uris.length > 0 && changes.length === 0) {
      notifyInfo('No changes to commit here.');
      return;
    }
    await this.commitView.startCommit(uris.length > 0 ? changes : undefined);
  }

  /** Add: puts the unversioned files under the selection under version control. */
  async add(arg?: unknown, all?: unknown): Promise<void> {
    const byRoot = new Map<string, string[]>();
    for (const uri of this.targets(arg, all)) {
      const repo = this.api.getRepository(uri);
      if (!repo) continue;
      const root = repo.rootUri.fsPath;
      byRoot.set(root, [...(byRoot.get(root) ?? []), git.toRel(root, uri.fsPath) || '.']);
    }
    if (byRoot.size === 0) {
      notifyWarning('Select a file that is under Git.');
      return;
    }
    try {
      for (const [root, paths] of byRoot) await git.addPaths(root, paths);
    } catch (e) {
      notifyError(`Add failed: ${git.gitErrorText(e)}`);
    }
    await this.actions.refreshGit();
  }

  /** Annotate with Git Blame: the built-in blame decoration of the editor. */
  async annotate(arg?: unknown): Promise<void> {
    const uri = this.actions.targetUri(arg);
    if (!uri || await isDirectory(uri)) return;
    await vscode.window.showTextDocument(uri, { preview: false });
    const commands = await vscode.commands.getCommands(true);
    if (commands.includes('git.blame.toggleEditorDecoration')) await vscode.commands.executeCommand('git.blame.toggleEditorDecoration');
    else notifyInfo('This version of VS Code has no built-in blame annotations.');
  }

  /** Show Current Revision: the committed version of the file, read-only. */
  async showCurrentRevision(arg?: unknown): Promise<void> {
    const t = this.actions.fileTarget(arg);
    if (!t) return;
    const uri = vscode.Uri.file(path.join(t.root, t.rel));
    if (await isDirectory(uri)) return;
    try {
      await vscode.window.showTextDocument(this.api.toGitUri(uri, 'HEAD'), { preview: true });
    } catch {
      notifyInfo('The file has no committed version yet.');
    }
  }

  async resolveConflicts(): Promise<void> {
    const conflicts = this.model.all().filter(c => c.status === 'conflict');
    if (conflicts.length === 0) {
      notifyInfo('There are no merge conflicts.');
      return;
    }
    const pick = conflicts.length === 1 ? { change: conflicts[0] } : await vscode.window.showQuickPick(
      conflicts.map(c => ({ label: path.posix.basename(c.path), description: c.path, change: c })),
      { title: 'Resolve Conflicts', placeHolder: `${plural(conflicts.length, 'file')} with conflicts` });
    if (!pick) return;
    const uri = vscode.Uri.file(path.join(pick.change.root, pick.change.path));
    const commands = await vscode.commands.getCommands(true);
    if (commands.includes('git.openMergeEditor')) await vscode.commands.executeCommand('git.openMergeEditor', uri);
    else await vscode.window.showTextDocument(uri, { preview: false });
  }

  // ---------- pull / merge / rebase ----------

  async pull(arg?: unknown): Promise<void> {
    const repo = await this.actions.pickRepo(arg);
    if (!repo) return;
    const root = repo.rootUri.fsPath;
    const info = await git.outgoing(root);
    if (!info.branch) { notifyWarning('Pull needs a branch: the repository is on a detached HEAD.'); return; }
    if (info.remotes.length === 0) { notifyWarning('No remote is defined for this repository. Add one with Manage Remotes….'); return; }

    let remote = info.remote ?? info.remotes[0];
    if (info.remotes.length > 1) {
      const pick = await vscode.window.showQuickPick(
        [remote, ...info.remotes.filter(r => r !== remote)].map(r => ({ label: r })), { title: `Pull into ${info.branch}`, placeHolder: 'Remote to pull from' });
      if (!pick) return;
      remote = pick.label;
    }
    const tracked = remote === info.remote ? info.target : undefined;
    const known = (await git.listBranches(root)).filter(b => b.kind === 'remote' && b.name.startsWith(`${remote}/`)).map(b => b.name.substring(remote.length + 1));
    let branch: string | undefined;
    if (known.length === 0) {
      branch = await vscode.window.showInputBox({ title: `Pull into ${info.branch}`, prompt: `Branch of ${remote} to pull`, value: tracked ?? info.branch });
    } else {
      const ordered = [...known.filter(b => b === tracked), ...known.filter(b => b !== tracked)];
      branch = (await vscode.window.showQuickPick(
        ordered.map(b => ({ label: b, description: b === tracked ? 'tracked branch' : '' })),
        { title: `Pull into ${info.branch}`, placeHolder: `Branch of ${remote} to pull` }))?.label;
    }
    if (!branch) return;

    const last = this.context.globalState.get<PullMethod>('jetlag.pullMethod', 'merge');
    const method = await vscode.window.showQuickPick(
      [...PULL_METHODS.filter(m => m.method === last), ...PULL_METHODS.filter(m => m.method !== last)],
      { title: `Pull ${remote}/${branch} into ${info.branch}`, placeHolder: 'How to bring the changes in' });
    if (!method) return;
    await this.context.globalState.update('jetlag.pullMethod', method.method);
    await this.pullFrom(repo, remote, branch, method.method);
  }

  /** Fetches `remote/branch` and brings it into the current branch. */
  async pullFrom(repo: GitRepository, remote: string, branch: string, method: PullMethod): Promise<void> {
    const root = repo.rootUri.fsPath;
    const before = await this.head(root);
    let fetched = true;
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Pulling ${remote}/${branch}…` }, async () => {
      try { await repo.fetch(remote, branch); } catch (e) { fetched = false; notifyError(`Pull failed: ${git.gitErrorText(e)}`); }
    });
    if (!fetched) return;
    const tracking = `refs/remotes/${remote}/${branch}`;
    const ref = (await git.execBuffer(root, ['rev-parse', '-q', '--verify', tracking], { allowFail: true })).code === 0 ? `${remote}/${branch}` : 'FETCH_HEAD';
    const args = method === 'rebase' ? ['rebase', ref]
      : ['merge', '--no-edit', ...(method === 'merge' ? [] : [`--${method}`]), ref];
    if (!(await this.run(root, 'Pull', args))) return;
    if (method === 'squash' && (await this.head(root)) === before) {
      const staged = (await git.exec(root, ['diff', '--cached', '--name-only'], { allowFail: true })).split('\n').filter(Boolean).length;
      notifyInfo(staged > 0 ? `Squashed changes of ${remote}/${branch} are ready to commit (${plural(staged, 'file')})` : 'All files are up to date');
      return;
    }
    await this.reportIncoming(root, before);
  }

  async merge(arg?: unknown): Promise<void> {
    const repo = await this.actions.pickRepo(arg);
    if (!repo) return;
    const root = repo.rootUri.fsPath;
    const current = (await this.currentBranch(root)) || 'HEAD';
    const branch = await this.pickBranch(root, `Branch to merge into ${current}`);
    if (branch) await this.mergeRef(root, branch.name);
  }

  async mergeRef(root: string, ref: string): Promise<void> {
    const before = await this.head(root);
    const current = (await this.currentBranch(root)) || 'HEAD';
    if (!(await this.run(root, `Merge of ${ref}`, ['merge', '--no-edit', ref]))) return;
    if ((await this.head(root)) === before) notifyInfo(`Already up to date with ${ref}`);
    else notifyInfo(`Merged ${ref} into ${current}`);
  }

  async rebase(arg?: unknown): Promise<void> {
    const repo = await this.actions.pickRepo(arg);
    if (!repo) return;
    const root = repo.rootUri.fsPath;
    const current = (await this.currentBranch(root)) || 'HEAD';
    const branch = await this.pickBranch(root, `Rebase ${current} onto`);
    if (branch) await this.rebaseOnto(root, branch.name);
  }

  async rebaseOnto(root: string, ref: string): Promise<void> {
    const current = (await this.currentBranch(root)) || 'HEAD';
    if (await this.run(root, `Rebase onto ${ref}`, ['rebase', ref])) notifyInfo(`Rebased ${current} onto ${ref}`);
  }

  /** Abort / continue / skip of an operation that stopped on conflicts, in the repository that is in that state. */
  async ongoing(kind: keyof git.OngoingOperation, title: string, args: string[], done: string): Promise<void> {
    for (const repo of this.api.repositories) {
      const root = repo.rootUri.fsPath;
      if (!(await git.ongoingOperation(root))[kind]) continue;
      if (await this.run(root, title, args)) notifyInfo(done);
      return;
    }
    notifyInfo('Nothing to do: no such operation is in progress.');
  }

  // ---------- branches ----------

  /** The Branches popup: new branch, checkout of a tag or revision, and per-branch actions. */
  async branches(arg?: unknown): Promise<void> {
    const repo = await this.actions.pickRepo(arg);
    if (!repo) return;
    const root = repo.rootUri.fsPath;
    const branches = await git.listBranches(root);
    const current = branches.find(b => b.current);
    const items: (vscode.QuickPickItem & { branch?: git.BranchInfo; run?: () => unknown })[] = [
      { label: '$(add) New Branch…', run: () => this.newBranch(repo.rootUri) },
      { label: '$(tag) Checkout Tag or Revision…', run: () => this.checkoutRevision(root) },
    ];
    for (const [label, kind] of [['Local Branches', 'local'], ['Remote Branches', 'remote']] as const) {
      const list = branches.filter(b => b.kind === kind);
      if (list.length === 0) continue;
      items.push({ label, kind: vscode.QuickPickItemKind.Separator });
      for (const b of list) {
        items.push({ label: `${b.current ? '$(check) ' : '$(git-branch) '}${b.name}`, description: [b.upstream, b.track].filter(Boolean).join('  '), branch: b });
      }
    }
    const title = `Git Branches in ${path.basename(root)}${current ? ` — ${current.name}` : ''}`;
    const pick = await vscode.window.showQuickPick(items, { title, placeHolder: 'Select a branch to see what you can do with it', matchOnDescription: true });
    if (!pick) return;
    if (pick.run) { await pick.run(); return; }
    if (pick.branch) await this.branchActions(repo, pick.branch, current?.name ?? '');
  }

  private async branchActions(repo: GitRepository, b: git.BranchInfo, current: string): Promise<void> {
    const root = repo.rootUri.fsPath;
    const here = current || 'HEAD';
    const sep: Item = { label: '', kind: vscode.QuickPickItemKind.Separator };
    const items: Item[] = [];
    if (!b.current) items.push({ label: 'Checkout', run: () => this.checkout(root, b) });
    items.push({ label: `New Branch from '${b.name}'…`, run: () => this.newBranch(repo.rootUri, b.name) });
    if (!b.current) {
      items.push(sep, { label: 'Show Diff with Working Tree', run: () => this.actions.compareWithRef(root, b.name, b.name, undefined) });
      items.push(sep, { label: `Rebase '${here}' onto '${b.name}'`, run: () => this.rebaseOnto(root, b.name) });
      items.push({ label: `Merge '${b.name}' into '${here}'`, run: () => this.mergeRef(root, b.name) });
    }
    if (b.kind === 'remote' && current) {
      const slash = b.name.indexOf('/');
      const remote = b.name.substring(0, slash);
      const name = b.name.substring(slash + 1);
      items.push({ label: `Pull into '${here}' Using Merge`, run: () => this.pullFrom(repo, remote, name, 'merge') });
      items.push({ label: `Pull into '${here}' Using Rebase`, run: () => this.pullFrom(repo, remote, name, 'rebase') });
    }
    items.push(sep);
    if (b.current) items.push({ label: 'Push…', run: () => this.actions.push() });
    if (b.kind === 'local') items.push({ label: 'Rename…', run: () => this.renameBranch(root, b.name) });
    if (!b.current) items.push({ label: 'Delete', run: () => this.deleteBranch(repo, b) });
    const pick = await vscode.window.showQuickPick(items, { title: b.name });
    await pick?.run?.();
  }

  /** Checks a branch out; a remote branch gets a local branch that tracks it. */
  async checkout(root: string, b: { name: string; kind: 'local' | 'remote' }): Promise<void> {
    let args = ['checkout', b.name];
    let name = b.name;
    if (b.kind === 'remote') {
      name = b.name.substring(b.name.indexOf('/') + 1);
      const exists = (await git.execBuffer(root, ['rev-parse', '-q', '--verify', `refs/heads/${name}`], { allowFail: true })).code === 0;
      args = exists ? ['checkout', name] : ['checkout', '-b', name, '--track', b.name];
    }
    if (await this.run(root, `Checkout of ${name}`, args)) notifyInfo(`Checked out ${name}`);
  }

  private async checkoutRevision(root: string): Promise<void> {
    const refs = (await git.listRefs(root)).filter(r => r.kind === 'tag');
    const pick = await new Promise<string | undefined>(resolve => {
      const qp = vscode.window.createQuickPick();
      qp.title = 'Checkout Tag or Revision';
      qp.placeholder = 'Tag, commit hash or any revision';
      qp.items = refs.map(r => ({ label: r.name, description: 'tag' }));
      qp.onDidAccept(() => { resolve(qp.selectedItems[0]?.label ?? qp.value.trim()); qp.hide(); });
      qp.onDidHide(() => { resolve(undefined); qp.dispose(); });
      qp.show();
    });
    if (pick && await this.run(root, `Checkout of ${pick}`, ['checkout', pick])) notifyInfo(`Checked out ${pick}`);
  }

  /** New Branch…: creates the branch from HEAD (or `from`) and checks it out. */
  async newBranch(arg?: unknown, from?: string): Promise<void> {
    const repo = await this.actions.pickRepo(arg);
    if (!repo) return;
    const root = repo.rootUri.fsPath;
    const name = await this.askBranchName(root, from ? `New Branch from ${from}` : 'New Branch');
    if (name) await this.createBranch(root, name, from);
  }

  async createBranch(root: string, name: string, from?: string): Promise<void> {
    if (await this.run(root, `New branch ${name}`, ['checkout', '-b', name, ...(from ? [from] : [])])) notifyInfo(`Branch ${name} was created and checked out`);
  }

  private async renameBranch(root: string, old: string): Promise<void> {
    const name = await this.askBranchName(root, `Rename Branch ${old}`, old);
    if (name && name !== old && await this.run(root, 'Rename branch', ['branch', '-m', old, name])) notifyInfo(`Renamed branch ${old} to ${name}`);
  }

  private async deleteBranch(repo: GitRepository, b: git.BranchInfo): Promise<void> {
    const root = repo.rootUri.fsPath;
    if (b.kind === 'remote') {
      const slash = b.name.indexOf('/');
      if (!(await this.confirm(`Delete remote branch ${b.name}?`, 'The branch is removed from the remote for everyone.', 'Delete'))) return;
      try {
        await repo.push(b.name.substring(0, slash), `:${b.name.substring(slash + 1)}`);
        notifyInfo(`Deleted remote branch ${b.name}`);
      } catch (e) {
        notifyError(`Delete failed: ${git.gitErrorText(e)}`);
      }
      await this.actions.refreshGit();
      return;
    }
    const safe = await git.execBuffer(root, ['branch', '-d', b.name], { allowFail: true });
    if (safe.code !== 0) {
      if (!/not fully merged/.test(safe.stderr)) { notifyError(`Delete failed: ${git.gitErrorText({ stderr: safe.stderr })}`); return; }
      if (!(await this.confirm(`Delete branch ${b.name}?`, 'It has commits that are not merged into the current branch or its tracked branch. They will be lost.', 'Delete'))) return;
      if (!(await this.run(root, 'Delete branch', ['branch', '-D', b.name]))) return;
    }
    notifyInfo(`Deleted branch ${b.name}`);
    await this.actions.refreshGit();
  }

  // ---------- tag / reset ----------

  async newTag(arg?: unknown): Promise<void> {
    const repo = await this.actions.pickRepo(arg);
    if (!repo) return;
    const root = repo.rootUri.fsPath;
    const name = (await vscode.window.showInputBox({ title: 'New Tag', prompt: 'Tag name (on the current commit)' }))?.trim();
    if (!name) return;
    const message = await vscode.window.showInputBox({ title: `New Tag ${name}`, prompt: 'Message (leave empty for a lightweight tag)' });
    if (message === undefined) return;
    const args = message.trim() ? ['tag', '-a', name, '-m', message.trim()] : ['tag', name];
    if (await this.run(root, `New tag ${name}`, args)) {
      notifyInfo(`Tag ${name} was created`, { 'Push Tags': () => vscode.commands.executeCommand('git.pushTags', repo.rootUri) });
    }
  }

  async resetHead(arg?: unknown): Promise<void> {
    const repo = await this.actions.pickRepo(arg);
    if (!repo) return;
    const root = repo.rootUri.fsPath;
    const current = (await this.currentBranch(root)) || 'HEAD';
    const rev = (await vscode.window.showInputBox({ title: `Reset ${current}`, prompt: 'To commit (hash, branch, tag, HEAD~1…)', value: 'HEAD' }))?.trim();
    if (!rev) return;
    if ((await git.execBuffer(root, ['rev-parse', '-q', '--verify', `${rev}^{commit}`], { allowFail: true })).code !== 0) {
      notifyError(`'${rev}' is not a commit.`);
      return;
    }
    const mode = await vscode.window.showQuickPick([
      { label: 'Soft', description: 'files stay as they are, the differences are staged', mode: 'soft' },
      { label: 'Mixed', description: 'files stay as they are, the differences are not staged', mode: 'mixed' },
      { label: 'Hard', description: 'files are reverted to that commit; local changes are lost', mode: 'hard' },
      { label: 'Keep', description: 'files are reverted to that commit; local changes are kept', mode: 'keep' },
    ], { title: `Reset ${current} to ${rev}`, placeHolder: 'Reset type' });
    if (!mode) return;
    if (mode.mode === 'hard' && !(await this.confirm(`Hard reset ${current} to ${rev}?`, 'All local changes are lost, and so are the commits after it that are on no other branch.', 'Reset'))) return;
    if (await this.run(root, 'Reset', ['reset', `--${mode.mode}`, rev])) notifyInfo(`Reset ${current} to ${rev} (${mode.label.toLowerCase()})`);
  }

  // ---------- remotes ----------

  async manageRemotes(arg?: unknown): Promise<void> {
    const repo = await this.actions.pickRepo(arg);
    if (!repo) return;
    const root = repo.rootUri.fsPath;
    const out = await git.exec(root, ['remote', '-v'], { allowFail: true });
    const remotes = new Map<string, string>();
    for (const line of out.split('\n')) {
      const m = /^(\S+)\s+(\S+)\s+\(fetch\)/.exec(line);
      if (m) remotes.set(m[1], m[2]);
    }
    const items: (vscode.QuickPickItem & { remote?: string; add?: boolean })[] = [{ label: '$(add) Add Remote…', add: true }];
    if (remotes.size > 0) items.push({ label: 'Remotes', kind: vscode.QuickPickItemKind.Separator });
    for (const [name, url] of remotes) items.push({ label: name, description: url, remote: name });
    const pick = await vscode.window.showQuickPick(items, { title: `Git Remotes of ${path.basename(root)}`, matchOnDescription: true });
    if (!pick) return;
    if (pick.add) {
      const name = (await vscode.window.showInputBox({ title: 'Add Remote', prompt: 'Name', value: remotes.has('origin') ? '' : 'origin' }))?.trim();
      if (!name) return;
      const url = (await vscode.window.showInputBox({ title: `Add Remote ${name}`, prompt: 'URL' }))?.trim();
      if (url && await this.run(root, 'Add remote', ['remote', 'add', name, url])) notifyInfo(`Remote ${name} was added`);
      return;
    }
    const remote = pick.remote!;
    const action = await vscode.window.showQuickPick([{ label: 'Change URL…', id: 'url' }, { label: 'Rename…', id: 'rename' }, { label: 'Remove', id: 'remove' }], { title: remote });
    if (action?.id === 'url') {
      const url = (await vscode.window.showInputBox({ title: `URL of ${remote}`, value: remotes.get(remote) }))?.trim();
      if (url && await this.run(root, 'Change remote URL', ['remote', 'set-url', remote, url])) notifyInfo(`URL of remote ${remote} was changed`);
    } else if (action?.id === 'rename') {
      const name = (await vscode.window.showInputBox({ title: `Rename Remote ${remote}`, value: remote }))?.trim();
      if (name && name !== remote && await this.run(root, 'Rename remote', ['remote', 'rename', remote, name])) notifyInfo(`Remote ${remote} was renamed to ${name}`);
    } else if (action?.id === 'remove') {
      if (await this.confirm(`Remove remote ${remote}?`, 'Its remote-tracking branches are removed as well. Nothing changes on the server.', 'Remove')
        && await this.run(root, 'Remove remote', ['remote', 'remove', remote])) notifyInfo(`Remote ${remote} was removed`);
    }
  }

  /** Whether any open repository is in the middle of a merge, rebase, revert or cherry-pick: drives the menu. */
  async updateContextKeys(): Promise<void> {
    const state: git.OngoingOperation = { merging: false, rebasing: false, reverting: false, cherryPicking: false };
    for (const repo of this.api.repositories) {
      const op = await git.ongoingOperation(repo.rootUri.fsPath).catch(() => undefined);
      if (!op) continue;
      for (const k of Object.keys(state) as (keyof git.OngoingOperation)[]) state[k] ||= op[k];
    }
    for (const [k, v] of Object.entries(state)) void vscode.commands.executeCommand('setContext', `jetlag.${k}`, v);
    void vscode.commands.executeCommand('setContext', 'jetlag.hasConflicts', this.model.all().some(c => c.status === 'conflict'));
  }
}
