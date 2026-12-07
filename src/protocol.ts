// Messages shared between the extension host and the webviews.

import type { ChangeStatus } from './git.ts';

export type IgnorePolicy = 'DEFAULT' | 'TRIM_WHITESPACES' | 'IGNORE_WHITESPACES' | 'IGNORE_WHITESPACES_CHUNKS';
export type HighlightPolicy = 'BY_LINE' | 'BY_WORD' | 'BY_WORD_SPLIT' | 'BY_CHAR' | 'DO_NOT_HIGHLIGHT';
export type ViewerMode = 'side-by-side' | 'unified';

export interface DiffSettings {
  ignore: IgnorePolicy;
  highlight: HighlightPolicy;
  /** Collapse unchanged fragments (IntelliJ: EXPAND_BY_DEFAULT = false in the changes view). */
  collapse: boolean;
  /** Context lines around a change when collapsing (IntelliJ: CONTEXT_RANGE = 4). */
  contextRange: number;
  syncScroll: boolean;
  mode: ViewerMode;
}

export const DEFAULT_DIFF_SETTINGS: DiffSettings = {
  ignore: 'DEFAULT',
  highlight: 'BY_WORD',
  collapse: true,
  contextRange: 4,
  syncScroll: true,
  mode: 'side-by-side',
};

export interface DiffSide {
  title: string;
  /** null: the file does not exist on this side. */
  text: string | null;
  binary?: boolean;
}

export interface EditorOptions {
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  tabSize: number;
  fontLigatures: boolean;
}

export interface DiffLoadMessage {
  type: 'load';
  requestId: number;
  index: number;
  count: number;
  /** File name and repository-relative directory, for the header. */
  name: string;
  dir: string;
  /** Path used to pick syntax highlighting. */
  path: string;
  left: DiffSide;
  right: DiffSide;
  editable: boolean;
  /** True when the left side is the base of local changes (the arrow reads "Revert"). */
  localChanges: boolean;
  editor: EditorOptions;
  settings: DiffSettings;
  workerUri: string;
  /** False when the diff only follows the selection of the commit window (the focus stays there). */
  takeFocus: boolean;
}

export type ToDiffWebview =
  | DiffLoadMessage
  | { type: 'sideChanged'; requestId: number; side: 'left' | 'right'; text: string | null }
  | { type: 'command'; command: 'next' | 'prev' | 'applyLeft' | 'jumpToSource' }
  | { type: 'editorOptions'; editor: EditorOptions };

export type FromDiffWebview =
  | { type: 'ready' }
  | { type: 'edit'; requestId: number; text: string }
  | { type: 'navFile'; delta: number }
  | { type: 'jumpToSource'; line: number; column: number }
  | { type: 'settings'; settings: DiffSettings }
  /** Sent after every comparison; lets the host (and the integration test) know the viewer really rendered. */
  | { type: 'rendered'; requestId: number; differences: number }
  | { type: 'error'; message: string };

// ---- Commit tool window ----

export interface ChangeItem {
  key: string;
  root: string;
  path: string;
  status: ChangeStatus;
}

export interface RepoState {
  root: string;
  name: string;
  branch: string;
  changes: ChangeItem[];
}

export interface CommitViewState {
  repos: RepoState[];
  included: string[];
  message: string;
  amend: boolean;
  busy: boolean;
  error: string;
}

export type ToCommitWebview =
  | { type: 'state'; state: CommitViewState }
  | { type: 'focusMessage' }
  | { type: 'setMessage'; message: string };

export type FromCommitWebview =
  | { type: 'ready' }
  | { type: 'include'; keys: string[]; included: boolean }
  | { type: 'message'; message: string }
  | { type: 'amend'; amend: boolean }
  | { type: 'selection'; keys: string[] }
  | { type: 'focus'; focused: boolean }
  | { type: 'commit'; push: boolean }
  | { type: 'showDiff'; key: string; preview?: boolean }
  | { type: 'jumpToSource'; key: string }
  | { type: 'rollback'; keys: string[] }
  | { type: 'addToVcs'; keys: string[] }
  | { type: 'delete'; keys: string[] }
  | { type: 'refresh' };

// ---- Push Commits window ----

export interface PushFileItem {
  status: 'A' | 'M' | 'D';
  path: string;
}

export interface PushCommitItem {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  subject: string;
  files: PushFileItem[];
}

export interface PushRepoState {
  root: string;
  name: string;
  /** Empty on a detached HEAD: nothing can be pushed. */
  branch: string;
  remotes: string[];
  /** Empty when the repository has no remote. */
  remote: string;
  target: string;
  /** The target branch does not exist on the remote yet. */
  isNew: boolean;
  /** Newest first. */
  commits: PushCommitItem[];
  more: boolean;
}

export interface PushViewState {
  repos: PushRepoState[];
  busy: boolean;
  error: string;
}

/** One file of the selected commits: its state before the oldest and after the newest of them. */
export interface PushDiffFile {
  root: string;
  path: string;
  leftRev?: string;
  rightRev?: string;
  leftTitle: string;
  rightTitle: string;
}

export type ToPushWebview = { type: 'state'; state: PushViewState };

export type FromPushWebview =
  | { type: 'ready' }
  | { type: 'setTarget'; root: string; remote: string; target: string }
  | { type: 'push'; roots: string[]; tags: boolean; force: boolean }
  | { type: 'showDiff'; files: PushDiffFile[]; index: number }
  | { type: 'cancel' };

// ---------- Pull window ----------

export interface PullViewState {
  repoName: string;
  /** The current branch, the one that is pulled into. */
  branch: string;
  remotes: string[];
  /** Remote and branch the window opens with. */
  remote: string;
  target: string;
  /** The branch the current one tracks, if any. */
  tracked?: { remote: string; branch: string };
  /** Known branches of every remote. */
  branches: Record<string, string[]>;
  /** Options chosen the last time, without the leading dashes. */
  options: string[];
  busy: boolean;
  error: string;
}

export type ToPullWebview = { type: 'state'; state: PullViewState };

export type FromPullWebview =
  | { type: 'ready' }
  | { type: 'pull'; remote: string; branch: string; options: string[] }
  | { type: 'cancel' };
