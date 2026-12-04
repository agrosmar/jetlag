import * as path from 'path';
import * as vscode from 'vscode';
import * as git from './git.ts';
import type { FileChange, GitApi, GitRepository } from './git.ts';

export function changeKey(c: { root: string; path: string }): string {
  return `${c.root}\u0000${c.path}`;
}

export interface RepoChanges {
  repo: GitRepository;
  root: string;
  name: string;
  branch: string;
  changes: FileChange[];
}

/** Local changes of all open repositories (working tree vs HEAD), kept fresh from the git extension's events. */
export class ChangesModel implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;

  private readonly disposables: vscode.Disposable[] = [];
  private readonly repoListeners = new Map<string, vscode.Disposable>();
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private again = false;
  repos: RepoChanges[] = [];

  constructor(private readonly api: GitApi) {
    for (const r of api.repositories) this.track(r);
    this.disposables.push(api.onDidOpenRepository(r => { this.track(r); this.schedule(); }));
    this.disposables.push(api.onDidCloseRepository(r => {
      this.repoListeners.get(r.rootUri.fsPath)?.dispose();
      this.repoListeners.delete(r.rootUri.fsPath);
      this.schedule();
    }));
    this.schedule(0);
  }

  private track(repo: GitRepository): void {
    const key = repo.rootUri.fsPath;
    if (this.repoListeners.has(key)) return;
    this.repoListeners.set(key, repo.state.onDidChange(() => this.schedule()));
  }

  schedule(delay = 150): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), delay);
  }

  async refresh(): Promise<void> {
    if (this.running) { this.again = true; return; }
    this.running = true;
    try {
      const result: RepoChanges[] = [];
      for (const repo of this.api.repositories) {
        const root = repo.rootUri.fsPath;
        let changes: FileChange[] = [];
        try {
          changes = await git.status(root);
        } catch (e) {
          console.error('jetlag: status failed', root, e);
        }
        changes.sort((a, b) => path.posix.basename(a.path).localeCompare(path.posix.basename(b.path)) || a.path.localeCompare(b.path));
        result.push({
          repo,
          root,
          name: path.basename(root),
          branch: repo.state.HEAD?.name ?? (repo.state.HEAD?.commit ? repo.state.HEAD.commit.substring(0, 8) : ''),
          changes,
        });
      }
      this.repos = result;
      this.emitter.fire();
    } finally {
      this.running = false;
      if (this.again) { this.again = false; this.schedule(50); }
    }
  }

  all(): FileChange[] {
    return this.repos.flatMap(r => r.changes);
  }

  find(key: string): FileChange | undefined {
    return this.all().find(c => changeKey(c) === key);
  }

  repoFor(root: string): GitRepository | undefined {
    return this.api.repositories.find(r => r.rootUri.fsPath === root);
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    for (const d of this.repoListeners.values()) d.dispose();
    for (const d of this.disposables) d.dispose();
    this.emitter.dispose();
  }
}
