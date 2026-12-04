import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import * as git from './git.ts';
import { DEFAULT_DIFF_SETTINGS } from './protocol.ts';
import type { DiffLoadMessage, DiffSettings, DiffSide, EditorOptions, FromDiffWebview, ToDiffWebview } from './protocol.ts';

/** One file comparison. Content is loaded lazily when the file is shown. */
export interface DiffSpec {
  root: string;
  /** Repository-relative path of the right side (forward slashes). */
  path: string;
  /** Path on the left side when it differs (renames, history). */
  leftPath?: string;
  /** Revision of the left side; undefined: the file does not exist there. */
  leftRev?: string;
  /** Revision of the right side; undefined together with rightWorkingTree=false: does not exist. */
  rightRev?: string;
  /** Right side is the working tree file (editable). */
  rightWorkingTree: boolean;
  leftTitle: string;
  rightTitle: string;
  /** Left side is the base of local changes. */
  localChanges?: boolean;
  /** The spec belongs to the list of local changes shown in the commit window. */
  inChangesList?: boolean;
}

const SETTINGS_KEY = 'jetlag.diffSettings';
const MAX_TEXT_SIZE = 4 * 1024 * 1024;

function normalizeEol(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

export class DiffPanel {
  private static instance: DiffPanel | undefined;

  static get current(): DiffPanel | undefined {
    return DiffPanel.instance;
  }

  static show(context: vscode.ExtensionContext, specs: DiffSpec[], index: number, preserveFocus = false): DiffPanel {
    if (!DiffPanel.instance) DiffPanel.instance = new DiffPanel(context);
    DiffPanel.instance.open(specs, index, preserveFocus);
    return DiffPanel.instance;
  }

  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private fileWatcher: vscode.Disposable | undefined;
  private ready = false;
  private specs: DiffSpec[] = [];
  private index = 0;
  private requestId = 0;
  private lastLeft: string | null = null;
  private lastRight: string | null = null;
  private applying: Promise<void> = Promise.resolve();
  private takeFocus = true;
  private refreshTimer: NodeJS.Timeout | undefined;
  /** Last report of the webview: which request it rendered and how many differences it found. */
  lastRendered: { requestId: number; differences: number } | undefined;
  lastError: string | undefined;

  private constructor(private readonly context: vscode.ExtensionContext) {
    this.panel = vscode.window.createWebviewPanel('jetlag.diff', 'Diff', { viewColumn: vscode.ViewColumn.Active, preserveFocus: false }, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist'), vscode.Uri.joinPath(context.extensionUri, 'resources')],
    });
    this.panel.iconPath = {
      light: vscode.Uri.joinPath(context.extensionUri, 'resources', 'icons', 'diff.svg'),
      dark: vscode.Uri.joinPath(context.extensionUri, 'resources', 'icons', 'diff_dark.svg'),
    };
    this.panel.webview.html = this.html();
    this.panel.webview.onDidReceiveMessage((m: FromDiffWebview) => this.onMessage(m), undefined, this.disposables);
    this.panel.onDidDispose(() => this.dispose(), undefined, this.disposables);

    this.disposables.push(vscode.workspace.onDidChangeTextDocument(e => {
      const spec = this.spec;
      if (!spec || !spec.rightWorkingTree) return;
      if (e.document.uri.fsPath === this.fsPath(spec)) this.pushRight(normalizeEol(e.document.getText()));
    }));
    this.disposables.push(vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('editor')) this.post({ type: 'editorOptions', editor: editorOptions() });
    }));
  }

  get currentIndex(): number {
    return this.index;
  }

  /** Replaces the file list without reloading the file that is shown. */
  replaceSpecs(specs: DiffSpec[], index: number): void {
    this.specs = specs;
    this.index = index;
  }

  close(): void {
    this.panel.dispose();
  }

  get currentRequestId(): number {
    return this.requestId;
  }

  get spec(): DiffSpec | undefined {
    return this.specs[this.index];
  }

  private fsPath(spec: DiffSpec): string {
    return path.join(spec.root, spec.path);
  }

  /** Called when a repository's state changed: HEAD may have moved, files may have been reverted. */
  scheduleRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => void this.refreshSides(), 300);
  }

  command(command: 'next' | 'prev' | 'applyLeft' | 'jumpToSource'): void {
    this.post({ type: 'command', command });
  }

  navigateFile(delta: number): void {
    const next = this.index + delta;
    if (next < 0 || next >= this.specs.length) return;
    this.index = next;
    this.takeFocus = true;
    void this.load();
  }

  private open(specs: DiffSpec[], index: number, preserveFocus: boolean): void {
    this.specs = specs;
    this.index = Math.max(0, Math.min(index, specs.length - 1));
    this.takeFocus = !preserveFocus;
    this.panel.reveal(this.panel.viewColumn, preserveFocus);
    void this.load();
  }

  private post(message: ToDiffWebview): void {
    if (this.ready) void this.panel.webview.postMessage(message);
  }

  private async readSides(spec: DiffSpec): Promise<{ left: DiffSide; right: DiffSide }> {
    const toSide = (title: string, buf: Buffer | undefined): DiffSide => {
      if (!buf) return { title, text: null };
      if (buf.length > MAX_TEXT_SIZE) return { title, text: null, binary: true };
      const { text, binary } = git.decodeText(buf);
      return binary ? { title, text: null, binary: true } : { title, text: normalizeEol(text) };
    };

    const leftBuf = spec.leftRev ? await git.showFile(spec.root, spec.leftRev, spec.leftPath ?? spec.path) : undefined;
    let right: DiffSide;
    if (spec.rightWorkingTree) {
      const fsPath = this.fsPath(spec);
      const doc = vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && d.uri.fsPath === fsPath);
      if (doc) {
        right = { title: spec.rightTitle, text: normalizeEol(doc.getText()) };
      } else {
        const buf = await fs.promises.readFile(fsPath).catch(() => undefined);
        right = toSide(spec.rightTitle, buf);
      }
    } else {
      const buf = spec.rightRev ? await git.showFile(spec.root, spec.rightRev, spec.path) : undefined;
      right = toSide(spec.rightTitle, buf);
    }
    return { left: toSide(spec.leftTitle, leftBuf), right };
  }

  private async load(): Promise<void> {
    const spec = this.spec;
    if (!spec) return;
    const requestId = ++this.requestId;
    this.panel.title = path.posix.basename(spec.path);
    if (!this.ready) return; // 'ready' triggers load again

    let sides: { left: DiffSide; right: DiffSide };
    try {
      sides = await this.readSides(spec);
    } catch (e) {
      void vscode.window.showErrorMessage(`Cannot load diff for ${spec.path}: ${(e as Error).message}`);
      return;
    }
    if (requestId !== this.requestId) return;

    this.lastLeft = sides.left.text;
    this.lastRight = sides.right.text;
    this.watchFile(spec);

    const message: DiffLoadMessage = {
      type: 'load',
      requestId,
      index: this.index,
      count: this.specs.length,
      name: path.posix.basename(spec.path),
      dir: path.posix.dirname(spec.path) === '.' ? '' : path.posix.dirname(spec.path),
      path: spec.path,
      left: sides.left,
      right: sides.right,
      editable: spec.rightWorkingTree && sides.right.text !== null,
      localChanges: !!spec.localChanges,
      editor: editorOptions(),
      settings: this.settings(),
      workerUri: this.panel.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'editor.worker.js')).toString(),
      takeFocus: this.takeFocus,
    };
    this.post(message);
  }

  private watchFile(spec: DiffSpec): void {
    this.fileWatcher?.dispose();
    this.fileWatcher = undefined;
    if (!spec.rightWorkingTree) return;
    const fsPath = this.fsPath(spec);
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(path.dirname(fsPath)), path.basename(fsPath)));
    const onChange = () => this.scheduleRefresh();
    watcher.onDidChange(onChange);
    watcher.onDidCreate(onChange);
    watcher.onDidDelete(onChange);
    this.fileWatcher = watcher;
  }

  private pushRight(text: string | null): void {
    if (text === this.lastRight) return;
    this.lastRight = text;
    this.post({ type: 'sideChanged', requestId: this.requestId, side: 'right', text });
  }

  private async refreshSides(): Promise<void> {
    const spec = this.spec;
    if (!spec || !this.ready) return;
    const requestId = this.requestId;
    let sides: { left: DiffSide; right: DiffSide };
    try {
      sides = await this.readSides(spec);
    } catch {
      return;
    }
    if (requestId !== this.requestId) return;
    if (sides.left.text !== this.lastLeft) {
      this.lastLeft = sides.left.text;
      this.post({ type: 'sideChanged', requestId, side: 'left', text: sides.left.text });
    }
    this.pushRight(sides.right.text);
  }

  private settings(): DiffSettings {
    return { ...DEFAULT_DIFF_SETTINGS, ...this.context.globalState.get<Partial<DiffSettings>>(SETTINGS_KEY, {}) };
  }

  private onMessage(m: FromDiffWebview): void {
    switch (m.type) {
      case 'ready':
        this.ready = true;
        void this.load();
        break;
      case 'edit':
        if (m.requestId === this.requestId) this.applyEdit(m.text);
        break;
      case 'navFile':
        this.navigateFile(m.delta);
        break;
      case 'jumpToSource':
        void this.jumpToSource(m.line, m.column);
        break;
      case 'settings':
        void this.context.globalState.update(SETTINGS_KEY, m.settings);
        break;
      case 'rendered':
        this.lastRendered = { requestId: m.requestId, differences: m.differences };
        break;
      case 'error':
        this.lastError = m.message;
        void vscode.window.showErrorMessage(m.message);
        break;
    }
  }

  /** Writes an edit made in the right pane back to the file, like IntelliJ's editable local side. */
  private applyEdit(text: string): void {
    const spec = this.spec;
    if (!spec || !spec.rightWorkingTree) return;
    const fsPath = this.fsPath(spec);
    this.lastRight = text;
    this.applying = this.applying.then(async () => {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(fsPath));
      if (normalizeEol(doc.getText()) === text) return;
      const eol = doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
      const edit = new vscode.WorkspaceEdit();
      const full = new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length));
      edit.replace(doc.uri, full, eol === '\n' ? text : text.replace(/\n/g, eol));
      if (await vscode.workspace.applyEdit(edit)) await doc.save();
    }).catch(e => {
      void vscode.window.showErrorMessage(`Cannot write ${spec.path}: ${(e as Error).message}`);
    });
  }

  private async jumpToSource(line: number, column: number): Promise<void> {
    const spec = this.spec;
    if (!spec) return;
    const uri = vscode.Uri.file(this.fsPath(spec));
    try {
      const pos = new vscode.Position(Math.max(0, line), Math.max(0, column));
      await vscode.window.showTextDocument(uri, { selection: new vscode.Range(pos, pos), preview: false });
    } catch {
      void vscode.window.showWarningMessage(`${spec.path} does not exist in the working tree.`);
    }
  }

  private html(): string {
    const webview = this.panel.webview;
    const dist = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', f)).toString();
    const nonce = Array.from({ length: 32 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 62)]).join('');
    const csp = [
      `default-src 'none'`,
      `img-src ${webview.cspSource} data:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource} data:`,
      `script-src 'nonce-${nonce}'`,
      `worker-src blob:`,
      `connect-src ${webview.cspSource}`,
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="stylesheet" href="${dist('diff.css')}">
<title>Diff</title>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${dist('diff.js')}"></script>
</body>
</html>`;
  }

  private dispose(): void {
    DiffPanel.instance = undefined;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.fileWatcher?.dispose();
    for (const d of this.disposables) d.dispose();
  }
}

function editorOptions(): EditorOptions {
  const cfg = vscode.workspace.getConfiguration('editor');
  const fontSize = cfg.get<number>('fontSize', 14);
  let lineHeight = cfg.get<number>('lineHeight', 0);
  // Same rule as VS Code: 0 = automatic, small values are multipliers.
  if (lineHeight === 0) lineHeight = Math.round(fontSize * 1.35);
  else if (lineHeight < 8) lineHeight = Math.round(lineHeight * fontSize);
  const ligatures = cfg.get<boolean | string>('fontLigatures', false);
  return {
    fontFamily: cfg.get<string>('fontFamily', 'Consolas, monospace'),
    fontSize,
    lineHeight,
    tabSize: cfg.get<number>('tabSize', 4),
    fontLigatures: ligatures === true || (typeof ligatures === 'string' && ligatures.length > 0),
  };
}
