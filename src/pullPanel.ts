import * as vscode from 'vscode';
import type { FromPullWebview, PullViewState, ToPullWebview } from './protocol.ts';

export type PullRequest = { remote: string; branch: string; options: string[] };

/**
 * The Pull window, IntelliJ's "Pull to <branch>" dialog: remote, branch and the pull options.
 * Pull closes the window and hands the choice to `onPull`.
 */
export class PullPanel {
  private static instance: PullPanel | undefined;

  static get current(): PullPanel | undefined {
    return PullPanel.instance;
  }

  static show(context: vscode.ExtensionContext, state: PullViewState, onPull: (request: PullRequest) => Promise<void>): PullPanel {
    PullPanel.instance?.panel.dispose();
    return PullPanel.instance = new PullPanel(context, state, onPull);
  }

  private readonly panel: vscode.WebviewPanel;

  private constructor(
    private readonly context: vscode.ExtensionContext,
    readonly state: PullViewState,
    private readonly onPull: (request: PullRequest) => Promise<void>,
  ) {
    this.panel = vscode.window.createWebviewPanel('jetlag.pull', `Pull to ${state.branch}`, { viewColumn: vscode.ViewColumn.Active, preserveFocus: false }, {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist')],
    });
    this.panel.iconPath = {
      light: vscode.Uri.joinPath(context.extensionUri, 'resources', 'icons', 'update.svg'),
      dark: vscode.Uri.joinPath(context.extensionUri, 'resources', 'icons', 'update_dark.svg'),
    };
    this.panel.webview.html = this.html();
    this.panel.webview.onDidReceiveMessage((m: FromPullWebview) => void this.onMessage(m));
    this.panel.onDidDispose(() => { if (PullPanel.instance === this) PullPanel.instance = undefined; });
  }

  /** Also used by the integration test, in place of a click on Pull. */
  async onMessage(m: FromPullWebview): Promise<void> {
    if (m.type === 'ready') {
      const message: ToPullWebview = { type: 'state', state: this.state };
      void this.panel.webview.postMessage(message);
    } else if (m.type === 'cancel') {
      this.panel.dispose();
    } else if (m.type === 'pull') {
      this.panel.dispose();
      await this.onPull({ remote: m.remote, branch: m.branch, options: m.options });
    }
  }

  private html(): string {
    const webview = this.panel.webview;
    const dist = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', f)).toString();
    const nonce = Array.from({ length: 32 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 62)]).join('');
    const csp = `default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'`;
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="stylesheet" href="${dist('pull.css')}">
<title>Pull</title>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${dist('pull.js')}"></script>
</body>
</html>`;
  }
}
