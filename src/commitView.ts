import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import * as git from './git.ts';
import type { FileChange } from './git.ts';
import { changeKey } from './changes.ts';
import type { ChangesModel } from './changes.ts';
import type { Actions } from './actions.ts';
import { DiffPanel } from './diffPanel.ts';
import { notifyError, notifyInfo, plural } from './notify.ts';
import type { CommitViewState, FromCommitWebview, ToCommitWebview } from './protocol.ts';

const DRAFT_KEY = 'jetlag.commitMessageDraft';

/** The Commit tool window: changes tree with checkboxes, commit message, Commit / Commit and Push. */
export class CommitViewProvider implements vscode.WebviewViewProvider {
  static readonly viewId = 'jetlag.commitView';

  private view: vscode.WebviewView | undefined;
  private ready = false;
  private pending: ToCommitWebview[] = [];
  private readonly included = new Set<string>();
  private message: string;
  private amend = false;
  private busy = false;
  private error = '';
  private selection: string[] = [];
  focused = false;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly model: ChangesModel,
    private readonly actions: Actions,
  ) {
    this.message = context.workspaceState.get<string>(DRAFT_KEY, '');
    model.onDidChange(() => {
      // Drop checkmarks of files that are no longer changed.
      const alive = new Set(model.all().map(changeKey));
      for (const k of [...this.included]) if (!alive.has(k)) this.included.delete(k);
      this.selection = this.selection.filter(k => alive.has(k));
      this.pushState();
    });
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.ready = false;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist'), vscode.Uri.joinPath(this.context.extensionUri, 'resources')],
    };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((m: FromCommitWebview) => void this.onMessage(m));
    view.onDidDispose(() => { this.view = undefined; this.ready = false; this.focused = false; });
    view.onDidChangeVisibility(() => { if (!view.visible) this.focused = false; });
  }

  selectedChanges(): FileChange[] {
    return this.selection.map(k => this.model.find(k)).filter((c): c is FileChange => !!c);
  }

  /** Ctrl+K: like CheckinProject — if nothing is checked yet, check all tracked changes, then focus the message. */
  async startCommit(only?: FileChange[]): Promise<void> {
    if (only) {
      // "Commit File… / Commit Directory…": exactly these changes are checked.
      this.included.clear();
      for (const c of only) this.included.add(changeKey(c));
    } else if (this.included.size === 0) {
      for (const c of this.model.all()) if (c.status !== 'unversioned') this.included.add(changeKey(c));
    }
    await this.focus();
    this.pushState();
    this.post({ type: 'focusMessage' });
  }

  async focus(): Promise<void> {
    await vscode.commands.executeCommand(`${CommitViewProvider.viewId}.focus`);
  }

  private post(message: ToCommitWebview): void {
    if (this.view && this.ready) void this.view.webview.postMessage(message);
    else if (message.type !== 'state') this.pending.push(message);
  }

  private state(): CommitViewState {
    return {
      repos: this.model.repos.map(r => ({
        root: r.root,
        name: r.name,
        branch: r.branch,
        changes: r.changes.map(c => ({ key: changeKey(c), root: c.root, path: c.path, status: c.status })),
      })),
      included: [...this.included],
      message: this.message,
      amend: this.amend,
      busy: this.busy,
      error: this.error,
    };
  }

  private pushState(): void {
    this.post({ type: 'state', state: this.state() });
  }

  private async onMessage(m: FromCommitWebview): Promise<void> {
    switch (m.type) {
      case 'ready':
        this.ready = true;
        this.pushState();
        for (const p of this.pending.splice(0)) this.post(p);
        break;
      case 'include':
        for (const k of m.keys) {
          if (m.included) this.included.add(k);
          else this.included.delete(k);
        }
        this.error = '';
        this.pushState();
        break;
      case 'message':
        this.message = m.message;
        if (this.error) { this.error = ''; this.pushState(); }
        void this.context.workspaceState.update(DRAFT_KEY, m.message);
        break;
      case 'amend':
        await this.setAmend(m.amend);
        break;
      case 'selection':
        this.selection = m.keys;
        break;
      case 'focus':
        this.focused = m.focused;
        break;
      case 'commit':
        await this.commit(m.push);
        break;
      case 'showDiff': {
        const change = this.model.find(m.key);
        // A single click only follows the selection when the diff is already open (IntelliJ's diff preview).
        if (change && (!m.preview || DiffPanel.current)) await this.actions.showLocalDiff(change, !!m.preview);
        break;
      }
      case 'jumpToSource': {
        const change = this.model.find(m.key);
        if (change) await this.jumpToSource(change);
        break;
      }
      case 'rollback':
        await this.actions.rollback(this.changes(m.keys));
        break;
      case 'addToVcs':
        await this.addToVcs(this.changes(m.keys));
        break;
      case 'delete':
        await this.deleteFiles(this.changes(m.keys));
        break;
      case 'refresh':
        await this.actions.refreshGit();
        break;
    }
  }

  private changes(keys: string[]): FileChange[] {
    return keys.map(k => this.model.find(k)).filter((c): c is FileChange => !!c);
  }

  async jumpToSource(change: FileChange): Promise<void> {
    if (change.status === 'deleted') return;
    await vscode.window.showTextDocument(vscode.Uri.file(path.join(change.root, change.path)), { preview: false });
  }

  async addToVcs(changes: FileChange[]): Promise<void> {
    const byRoot = new Map<string, string[]>();
    for (const c of changes) if (c.status === 'unversioned') byRoot.set(c.root, [...(byRoot.get(c.root) ?? []), c.path]);
    try {
      for (const [root, paths] of byRoot) await git.addPaths(root, paths);
    } catch (e) {
      void vscode.window.showErrorMessage(`Add failed: ${git.gitErrorText(e)}`);
    }
    await this.actions.refreshGit();
  }

  async deleteFiles(changes: FileChange[]): Promise<void> {
    const existing = changes.filter(c => c.status !== 'deleted');
    if (existing.length === 0) return;
    const answer = await vscode.window.showWarningMessage(
      `Delete ${existing.length} file${existing.length === 1 ? '' : 's'}?`,
      { modal: true, detail: existing.slice(0, 12).map(c => c.path).join('\n') }, 'Delete');
    if (answer !== 'Delete') return;
    for (const c of existing) {
      try {
        await vscode.workspace.fs.delete(vscode.Uri.file(path.join(c.root, c.path)), { useTrash: true });
      } catch (e) {
        void vscode.window.showErrorMessage(`Cannot delete ${c.path}: ${(e as Error).message}`);
      }
    }
    await this.actions.refreshGit();
  }

  private async setAmend(amend: boolean): Promise<void> {
    this.amend = amend;
    if (amend && this.message.trim() === '') {
      // IntelliJ loads the message of the commit being amended.
      const root = this.model.repos.find(r => r.changes.some(c => this.included.has(changeKey(c))))?.root ?? this.model.repos[0]?.root;
      if (root) {
        const last = (await git.exec(root, ['log', '-1', '--format=%B'], { allowFail: true })).replace(/\s+$/, '');
        if (last) {
          this.message = last;
          this.post({ type: 'setMessage', message: last });
        }
      }
    }
    this.error = '';
    this.pushState();
  }

  async commit(push: boolean): Promise<void> {
    if (this.busy) return;
    const files = this.model.all().filter(c => this.included.has(changeKey(c)));
    const noMessage = this.message.trim() === '';
    const noFiles = files.length === 0 && !this.amend;
    if (noMessage || noFiles) {
      this.error = noMessage && noFiles ? 'Select files to commit and specify commit message'
        : noFiles ? 'Select files to commit' : 'Specify commit message';
      this.pushState();
      return;
    }

    this.busy = true;
    this.error = '';
    this.pushState();
    try {
      await vscode.workspace.saveAll(false);
      const byRoot = new Map<string, FileChange[]>();
      for (const f of files) byRoot.set(f.root, [...(byRoot.get(f.root) ?? []), f]);
      if (byRoot.size === 0 && this.amend) {
        const root = this.model.repos[0]?.root;
        if (root) byRoot.set(root, []);
      }
      // Files may have been reverted on disk since the last status refresh.
      for (const [root, list] of byRoot) {
        byRoot.set(root, list.filter(f => f.status === 'deleted' || fs.existsSync(path.join(root, f.path))));
      }
      const hashes: string[] = [];
      for (const [root, list] of byRoot) hashes.push(await git.commitFiles(root, list, this.message, this.amend));

      const subject = this.message.trim().split('\n')[0];
      const done = files.length > 0 ? `${plural(files.length, 'file')} committed: ${subject}` : `Commit amended: ${subject}`;
      // Commit and Push opens the push window next: a toast would sit on top of its Push button, so the result
      // goes to the status bar instead.
      if (push) vscode.window.setStatusBarMessage(`$(check) ${done}`, 8000);
      else notifyInfo(done);
      this.included.clear();
      this.message = '';
      this.amend = false;
      void this.context.workspaceState.update(DRAFT_KEY, '');
      this.post({ type: 'setMessage', message: '' });
    } catch (e) {
      this.error = git.gitErrorText(e);
      notifyError(`Commit failed: ${(e as git.GitError).stderr?.trim() || (e as Error).message}`);
      push = false;
    } finally {
      this.busy = false;
      await this.actions.refreshGit();
      this.pushState();
    }
    if (push) await this.actions.push();
  }

  private html(webview: vscode.Webview): string {
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'commit.js')).toString();
    const style = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'commit.css')).toString();
    const nonce = Array.from({ length: 32 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 62)]).join('');
    const csp = `default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'`;
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="stylesheet" href="${style}">
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}
