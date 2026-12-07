import * as path from 'path';
import * as vscode from 'vscode';
import * as git from './git.ts';
import type { GitApi } from './git.ts';
import { DiffPanel } from './diffPanel.ts';
import { notifyError, notifyInfo, notifyWarning, plural } from './notify.ts';
import type { FromPushWebview, PushDiffFile, PushRepoState, PushViewState, ToPushWebview } from './protocol.ts';

/** ForcePushMode.ForceWithLease of the git extension API. */
const FORCE_WITH_LEASE = 1;

/** The Push Commits window: outgoing commits per repository, the files they change, Push / Force Push / Cancel. */
export class PushPanel {
  private static instance: PushPanel | undefined;

  static get current(): PushPanel | undefined {
    return PushPanel.instance;
  }

  static show(context: vscode.ExtensionContext, api: GitApi, onPushed: () => Promise<void>): PushPanel {
    if (PushPanel.instance) PushPanel.instance.panel.reveal();
    else PushPanel.instance = new PushPanel(context, api, onPushed);
    void PushPanel.instance.refresh();
    return PushPanel.instance;
  }

  private readonly panel: vscode.WebviewPanel;
  private ready = false;
  private busy = false;
  private error = '';
  private seq = 0;
  private refreshTimer: NodeJS.Timeout | undefined;
  /** Push targets chosen in the window, by repository root. */
  private readonly targets = new Map<string, { remote: string; target: string }>();
  /** What the window shows; undefined until the first load finished. */
  repos: PushRepoState[] | undefined;

  private constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly api: GitApi,
    private readonly onPushed: () => Promise<void>,
  ) {
    this.panel = vscode.window.createWebviewPanel('jetlag.push', 'Push Commits', { viewColumn: vscode.ViewColumn.Active, preserveFocus: false }, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist'), vscode.Uri.joinPath(context.extensionUri, 'resources')],
    });
    this.panel.iconPath = {
      light: vscode.Uri.joinPath(context.extensionUri, 'resources', 'icons', 'push.svg'),
      dark: vscode.Uri.joinPath(context.extensionUri, 'resources', 'icons', 'push_dark.svg'),
    };
    this.panel.webview.html = this.html();
    this.panel.webview.onDidReceiveMessage((m: FromPushWebview) => void this.onMessage(m));
    this.panel.onDidDispose(() => {
      if (PushPanel.instance === this) PushPanel.instance = undefined;
      if (this.refreshTimer) clearTimeout(this.refreshTimer);
    });
  }

  close(): void {
    this.panel.dispose();
  }

  /** Called when a repository's state changed: there may be new commits, or fewer after a fetch. */
  scheduleRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => { if (!this.busy) void this.refresh(); }, 300);
  }

  async refresh(): Promise<void> {
    const seq = ++this.seq;
    const repos = await Promise.all(this.api.repositories.map(async (repo): Promise<PushRepoState> => {
      const root = repo.rootUri.fsPath;
      const info = await git.outgoing(root, this.targets.get(root));
      return {
        root,
        name: path.basename(root),
        branch: info.branch ?? '',
        remotes: info.remotes,
        remote: info.remote ?? '',
        target: info.target ?? '',
        isNew: info.isNew,
        commits: info.commits,
        more: info.more,
      };
    }));
    if (seq !== this.seq) return;
    this.repos = repos;
    this.postState();
  }

  private postState(): void {
    if (!this.ready || !this.repos) return;
    const state: PushViewState = { repos: this.repos, busy: this.busy, error: this.error };
    const message: ToPushWebview = { type: 'state', state };
    void this.panel.webview.postMessage(message);
  }

  private async onMessage(m: FromPushWebview): Promise<void> {
    switch (m.type) {
      case 'ready':
        this.ready = true;
        this.postState();
        break;
      case 'setTarget':
        this.targets.set(m.root, { remote: m.remote, target: m.target });
        this.error = '';
        await this.refresh();
        break;
      case 'push':
        await this.push(m.roots, m.tags, m.force);
        break;
      case 'showDiff':
        this.showDiff(m.files, m.index);
        break;
      case 'cancel':
        this.close();
        break;
    }
  }

  private showDiff(files: PushDiffFile[], index: number): void {
    if (files.length === 0) return;
    DiffPanel.show(this.context, files.map(f => ({
      root: f.root,
      path: f.path,
      leftRev: f.leftRev,
      rightRev: f.rightRev,
      rightWorkingTree: false,
      leftTitle: f.leftTitle,
      rightTitle: f.rightTitle,
    })), index);
  }

  /** Pushes the given repositories to the targets shown in the window. The window closes when all of them succeeded. */
  async push(roots: string[], tags: boolean, force: boolean): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.error = '';
    this.postState();

    const failures: string[] = [];
    const done: string[] = [];
    let total = 0;
    try {
      await this.refresh(); // push what is there now, not what was there when the window opened
      const jobs = (this.repos ?? []).filter(r => roots.includes(r.root) && r.branch && r.remote && r.target);
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Pushing…' }, async () => {
        for (const job of jobs) {
          const repo = this.api.repositories.find(r => r.rootUri.fsPath === job.root);
          if (!repo) continue;
          try {
            if (job.commits.length > 0 || job.isNew || force) {
              const refspec = job.target === job.branch ? job.branch : `${job.branch}:${job.target}`;
              const tracksNothing = !repo.state.HEAD?.upstream;
              await repo.push(job.remote, refspec, tracksNothing, force ? FORCE_WITH_LEASE : undefined);
              total += job.commits.length;
              done.push(`${job.remote}/${job.target}`);
            }
            if (tags) await vscode.commands.executeCommand('git.pushTags', repo.rootUri);
          } catch (e) {
            failures.push(`${jobs.length > 1 ? `${job.name}: ` : ''}${pushErrorText(e, job)}`);
          }
        }
      });
    } catch (e) {
      failures.push(git.gitErrorText(e));
    }

    this.busy = false;
    if (failures.length > 0) {
      this.error = failures.join('\n');
      const rejected = failures.some(f => f.includes('was rejected'));
      if (rejected) notifyWarning(`Push rejected. ${failures.join(' ')}`, { 'Update Project': () => vscode.commands.executeCommand('jetlag.update') });
      // Any other failure is shown in the window itself: a toast would cover the Push button needed to retry.
      await this.onPushed().catch(() => undefined);
      await this.refresh();
      return;
    }
    const where = done.length > 0 ? ` to ${done.join(', ')}` : '';
    const what = total > 0 ? `Pushed ${plural(total, 'commit')}${where}`
      : done.length > 0 ? `Pushed${where}`
      : tags ? 'Pushed tags' : 'Everything is up to date';
    notifyInfo(force && done.length > 0 ? `${what} (force push)` : what);
    this.close();
    await this.onPushed().catch(() => undefined);
  }

  private html(): string {
    const webview = this.panel.webview;
    const dist = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', f)).toString();
    const nonce = Array.from({ length: 32 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 62)]).join('');
    const csp = `default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'`;
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="stylesheet" href="${dist('push.css')}">
<title>Push Commits</title>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${dist('push.js')}"></script>
</body>
</html>`;
  }
}

function pushErrorText(e: unknown, job: PushRepoState): string {
  const err = e as { stderr?: string; message?: string; gitErrorCode?: string };
  const text = (err.stderr || err.message || String(e)).trim();
  if (err.gitErrorCode === 'PushRejected' || /\[rejected\]|non-fast-forward|fetch first/.test(text)) {
    return `Push of ${job.branch} to ${job.remote}/${job.target} was rejected: the remote has commits that are not in your branch. ` +
      'Update the project (Ctrl+T) and push again.';
  }
  const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 0 && !l.startsWith('hint:'));
  return lines.slice(-3).join(' ') || 'Push failed.';
}
