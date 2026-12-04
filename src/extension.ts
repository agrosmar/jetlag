import * as vscode from 'vscode';
import { Actions } from './actions.ts';
import { ChangesModel } from './changes.ts';
import { CommitViewProvider } from './commitView.ts';
import { DiffPanel } from './diffPanel.ts';
import { PushPanel } from './pushPanel.ts';
import { notifyInfo, notifyWarning, plural } from './notify.ts';
import * as git from './git.ts';
import { getGitApi } from './git.ts';

export async function activate(context: vscode.ExtensionContext): Promise<unknown> {
  const api = await getGitApi();
  const model = new ChangesModel(api);
  const actions = new Actions(context, api, model);
  const commitView = new CommitViewProvider(context, model, actions);

  context.subscriptions.push(model);
  context.subscriptions.push(vscode.window.registerWebviewViewProvider(CommitViewProvider.viewId, commitView, { webviewOptions: { retainContextWhenHidden: true } }));
  context.subscriptions.push(model.onDidChange(() => {
    DiffPanel.current?.scheduleRefresh();
    void actions.syncLocalDiff();
    PushPanel.current?.scheduleRefresh();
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

  register('jetlag.commit', () => commitView.startCommit());
  register('jetlag.focusCommit', () => commitView.focus());
  register('jetlag.push', () => actions.push());
  register('jetlag.update', () => actions.update());
  register('jetlag.fetch', () => actions.fetch());
  register('jetlag.rollback', (arg?: unknown) => {
    // In the commit window Ctrl+Alt+Z rolls back the selected changes, elsewhere the current file.
    if (commitView.focused && commitView.selectedChanges().length > 0) return actions.rollback(commitView.selectedChanges());
    return actions.rollbackCurrent(arg);
  });
  register('jetlag.showDiff', (arg?: unknown) => actions.showDiff(arg));
  register('jetlag.compareWithBranch', (arg?: unknown) => actions.compareWithBranch(arg));
  register('jetlag.compareWithRevision', (arg?: unknown) => actions.compareWithRevision(arg));
  register('jetlag.showHistory', (arg?: unknown) => actions.showHistory(arg));
  register('jetlag.branches', (arg?: unknown) => actions.branches(arg));
  register('jetlag.vcsPopup', (arg?: unknown) => actions.vcsPopup(arg));
  register('jetlag.showLog', () => actions.showLog());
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
  return { model, actions, commitView, git, diffPanel: () => DiffPanel.current, pushPanel: () => PushPanel.current };
}

export function deactivate(): void {
  // nothing to do: everything is registered in context.subscriptions
}
