import * as vscode from 'vscode';
import { Actions } from './actions.ts';
import { ChangesModel } from './changes.ts';
import { CommitViewProvider } from './commitView.ts';
import { DiffPanel } from './diffPanel.ts';
import { PullPanel } from './pullPanel.ts';
import { PushPanel } from './pushPanel.ts';
import { RepoActions } from './repoActions.ts';
import { notifyInfo, notifyWarning, plural } from './notify.ts';
import * as git from './git.ts';
import { getGitApi } from './git.ts';

export async function activate(context: vscode.ExtensionContext): Promise<unknown> {
  const api = await getGitApi();
  const model = new ChangesModel(api);
  const actions = new Actions(context, api, model);
  const commitView = new CommitViewProvider(context, model, actions);
  const repoActions = new RepoActions(context, api, model, actions, commitView);

  context.subscriptions.push(model);
  context.subscriptions.push(vscode.window.registerWebviewViewProvider(CommitViewProvider.viewId, commitView, { webviewOptions: { retainContextWhenHidden: true } }));
  context.subscriptions.push(model.onDidChange(() => {
    DiffPanel.current?.scheduleRefresh();
    void actions.syncLocalDiff();
    PushPanel.current?.scheduleRefresh();
    void repoActions.updateContextKeys();
  }));

  // Conflicts can come from anywhere (update, merge, rebase, unstash, the terminal): report them when they appear.
  let conflicts = 0;
  context.subscriptions.push(model.onDidChange(() => {
    const now = model.all().filter(c => c.status === 'conflict');
    if (now.length > 0 && conflicts === 0) {
      const names = now.slice(0, 3).map(c => c.path.substring(c.path.lastIndexOf('/') + 1)).join(', ') + (now.length > 3 ? '…' : '');
      notifyWarning(`${plural(now.length, 'file')} with merge conflicts: ${names}`, {
        'Show Conflicts': () => commitView.focus(),
        'Open File': () => vscode.window.showTextDocument(vscode.Uri.file(`${now[0].root}/${now[0].path}`), { preview: false }),
      });
    } else if (now.length === 0 && conflicts > 0) {
      notifyInfo('All merge conflicts are resolved');
    }
    conflicts = now.length;
  }));

  const register = (id: string, fn: (...args: any[]) => unknown) => {
    context.subscriptions.push(vscode.commands.registerCommand(id, async (...args: any[]) => {
      try {
        await fn(...args);
      } catch (e) {
        void vscode.window.showErrorMessage(`Jetlag: ${(e as Error).message}`);
      }
    }));
  };

  /** Context-menu commands of the commit view receive the data-vscode-context of the clicked row. */
  const fromContext = (ctx: { key?: string } | undefined) => {
    const selected = commitView.selectedChanges();
    const clicked = ctx?.key ? model.find(ctx.key) : undefined;
    if (clicked && !selected.includes(clicked)) return [clicked];
    return selected.length > 0 ? selected : clicked ? [clicked] : [];
  };

  /**
   * A command of the Git menu gets the clicked explorer resource. Started from the commit window it gets the
   * data-vscode-context instead, and from Source Control the repository: both are turned into the file that was
   * clicked (with the rest of the selection), or into the root of the project.
   */
  const targeted = (fn: (arg?: unknown, all?: unknown) => unknown) => async (arg?: unknown, all?: unknown) => {
    const ctx = arg as { webviewSection?: string; key?: string; root?: string; rootUri?: unknown } | undefined;
    if (!ctx || typeof ctx !== 'object' || arg instanceof vscode.Uri) return fn(arg, all);
    if (ctx.rootUri instanceof vscode.Uri) return fn(ctx.rootUri);
    if (!ctx.webviewSection) return fn(arg, all);
    if (ctx.webviewSection === 'file') {
      const clicked = ctx.key ? model.find(ctx.key) : undefined;
      const files = fromContext(ctx);
      const uris = [...new Set(clicked ? [clicked, ...files] : files)].map(c => vscode.Uri.file(`${c.root}/${c.path}`));
      if (uris.length > 0) return fn(uris[0], uris);
    }
    const root = ctx.root ? vscode.Uri.file(ctx.root) : (await actions.pickProject())?.rootUri;
    if (root) return fn(root);
  };

  register('jetlag.commit', () => commitView.startCommit());
  register('jetlag.focusCommit', () => commitView.focus());
  register('jetlag.push', () => actions.push());
  register('jetlag.update', () => actions.update());
  register('jetlag.fetch', () => actions.fetch());
  const rollbackTarget = targeted((arg, all) => actions.rollbackCurrent(arg, all));
  register('jetlag.rollback', (arg?: unknown, all?: unknown) => {
    // In the commit window Ctrl+Alt+Z rolls back the selected changes, elsewhere the current file.
    if (arg === undefined && commitView.focused && commitView.selectedChanges().length > 0) return actions.rollback(commitView.selectedChanges());
    return rollbackTarget(arg, all);
  });
  register('jetlag.showDiff', targeted(arg => actions.showDiff(arg)));
  register('jetlag.compareWithBranch', targeted(arg => actions.compareWithBranch(arg)));
  register('jetlag.compareWithRevision', targeted(arg => actions.compareWithRevision(arg)));
  register('jetlag.showHistory', targeted(arg => actions.showHistory(arg)));
  register('jetlag.showLog', () => actions.showLog());

  // The Git menu, in the order of IntelliJ's Git.ContextMenu / Git.MainMenu.
  const menu: { label: string; key?: string; run: (arg?: unknown, all?: unknown) => unknown; id?: string; separator?: boolean }[] = [
    { label: 'Commit…', key: 'Ctrl+K', run: () => commitView.startCommit() },
    { label: 'Commit File…', id: 'jetlag.commitFile', run: (arg, all) => repoActions.commitSelection(arg, all) },
    { label: 'Commit Directory…', id: 'jetlag.commitDirectory', run: (arg, all) => repoActions.commitSelection(arg, all) },
    { label: 'Add', id: 'jetlag.add', run: (arg, all) => repoActions.add(arg, all) },
    { label: 'Annotate with Git Blame', id: 'jetlag.annotate', run: arg => repoActions.annotate(arg), separator: true },
    { label: 'Show Diff', key: 'Ctrl+D in the Commit window', run: arg => actions.showDiff(arg) },
    { label: 'Compare with Revision…', run: arg => actions.compareWithRevision(arg) },
    { label: 'Compare with Branch or Tag…', run: arg => actions.compareWithBranch(arg) },
    { label: 'Show History', run: arg => actions.showHistory(arg) },
    { label: 'Show History for Selection', id: 'jetlag.showHistoryForSelection', run: () => actions.showHistoryForSelection() },
    { label: 'Show Current Revision', id: 'jetlag.showCurrentRevision', run: arg => repoActions.showCurrentRevision(arg) },
    { label: 'Rollback…', key: 'Ctrl+Alt+Z', run: (arg, all) => actions.rollbackCurrent(arg, all) },
    { label: 'Resolve Conflicts…', id: 'jetlag.resolveConflicts', run: () => repoActions.resolveConflicts(), separator: true },
    { label: 'Push…', key: 'Ctrl+Shift+K', run: () => actions.push(), separator: true },
    { label: 'Pull…', id: 'jetlag.pull', run: arg => repoActions.pull(arg) },
    { label: 'Update Project…', key: 'Ctrl+T', run: () => actions.update() },
    { label: 'Fetch', run: () => actions.fetch() },
    { label: 'Merge…', id: 'jetlag.merge', run: arg => repoActions.merge(arg), separator: true },
    { label: 'Abort Merge', id: 'jetlag.abortMerge', run: () => repoActions.ongoing('merging', 'Abort merge', ['merge', '--abort'], 'Merge aborted') },
    { label: 'Rebase…', id: 'jetlag.rebase', run: arg => repoActions.rebase(arg) },
    { label: 'Continue Rebase', id: 'jetlag.continueRebase', run: () => repoActions.ongoing('rebasing', 'Continue rebase', ['rebase', '--continue'], 'Rebase finished') },
    { label: 'Skip Commit in Rebase', id: 'jetlag.skipRebase', run: () => repoActions.ongoing('rebasing', 'Skip commit', ['rebase', '--skip'], 'Rebase finished') },
    { label: 'Abort Rebase', id: 'jetlag.abortRebase', run: () => repoActions.ongoing('rebasing', 'Abort rebase', ['rebase', '--abort'], 'Rebase aborted') },
    { label: 'Branches…', key: 'Ctrl+Shift+`', id: 'jetlag.branches', run: arg => repoActions.branches(arg), separator: true },
    { label: 'New Branch…', id: 'jetlag.newBranch', run: arg => repoActions.newBranch(arg) },
    { label: 'New Tag…', id: 'jetlag.newTag', run: arg => repoActions.newTag(arg) },
    { label: 'Reset HEAD…', id: 'jetlag.resetHead', run: arg => repoActions.resetHead(arg) },
    { label: 'Show Git Log', key: 'Alt+9', run: () => actions.showLog() },
    { label: 'Stash Changes…', id: 'jetlag.stash', run: () => vscode.commands.executeCommand('git.stash'), separator: true },
    { label: 'Unstash Changes…', id: 'jetlag.unstash', run: () => vscode.commands.executeCommand('git.stashPop') },
    { label: 'Manage Remotes…', id: 'jetlag.manageRemotes', run: arg => repoActions.manageRemotes(arg), separator: true },
    { label: 'Clone…', id: 'jetlag.clone', run: () => vscode.commands.executeCommand('git.clone') },
    { label: 'Abort Revert', id: 'jetlag.abortRevert', run: () => repoActions.ongoing('reverting', 'Abort revert', ['revert', '--abort'], 'Revert aborted') },
    { label: 'Abort Cherry-Pick', id: 'jetlag.abortCherryPick', run: () => repoActions.ongoing('cherryPicking', 'Abort cherry-pick', ['cherry-pick', '--abort'], 'Cherry-pick aborted') },
  ];
  // Only the entries that take the clicked resource need it resolved (the others would ask for a repository in vain).
  for (const m of menu) if (m.id) register(m.id, m.run.length > 0 ? targeted(m.run) : m.run);

  /** Alt+`: the same actions as a popup, without the ones that only apply to an operation in progress. */
  register('jetlag.vcsPopup', async (arg?: unknown) => {
    const hidden = /^(Commit (File|Directory)…|Abort .*|Continue Rebase|Skip Commit in Rebase)$/;
    const items: (vscode.QuickPickItem & { run?: (arg?: unknown) => unknown })[] = [];
    for (const m of menu) {
      if (hidden.test(m.label)) continue;
      if (m.separator) items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
      items.push({ label: m.label, description: m.key, run: m.run });
    }
    const pick = await vscode.window.showQuickPick(items, { title: 'VCS Operations' });
    await pick?.run?.(arg);
  });
  register('jetlag.refresh', () => actions.refreshGit());

  register('jetlag.diff.next', () => DiffPanel.current?.command('next'));
  register('jetlag.diff.prev', () => DiffPanel.current?.command('prev'));
  register('jetlag.diff.nextFile', () => DiffPanel.current?.navigateFile(1));
  register('jetlag.diff.prevFile', () => DiffPanel.current?.navigateFile(-1));
  register('jetlag.diff.applyLeft', () => DiffPanel.current?.command('applyLeft'));
  register('jetlag.diff.jumpToSource', () => DiffPanel.current?.command('jumpToSource'));

  register('jetlag.view.showDiff', (ctx?: { key?: string }) => {
    const [first] = fromContext(ctx);
    if (first) return actions.showLocalDiff(first);
  });
  register('jetlag.view.jumpToSource', (ctx?: { key?: string }) => {
    const [first] = fromContext(ctx);
    if (first) return commitView.jumpToSource(first);
  });
  register('jetlag.view.rollback', (ctx?: { key?: string }) => actions.rollback(fromContext(ctx)));
  register('jetlag.view.addToVcs', (ctx?: { key?: string }) => commitView.addToVcs(fromContext(ctx)));
  register('jetlag.view.delete', (ctx?: { key?: string }) => commitView.deleteFiles(fromContext(ctx)));
  register('jetlag.view.showHistory', (ctx?: { key?: string }) => {
    const [first] = fromContext(ctx);
    if (first) return actions.showHistory(vscode.Uri.file(`${first.root}/${first.path}`));
  });

  // Used by the integration test.
  return { model, actions, commitView, git, repoActions, diffPanel: () => DiffPanel.current, pushPanel: () => PushPanel.current, pullPanel: () => PullPanel.current };
}

export function deactivate(): void {
  // nothing to do: everything is registered in context.subscriptions
}
