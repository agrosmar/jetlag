# Jetlag for VS Code

Moved from a JetBrains IDE to VS Code and your fingers still reach for `Ctrl+K`? Jetlag is the cure: an
IntelliJ-style commit tool window, push window, diff viewer and VCS shortcuts, in VS Code.

Jetlag is an independent project. It is not affiliated with or endorsed by JetBrains; IntelliJ IDEA is a trademark
of JetBrains s.r.o. See [NOTICE.md](NOTICE.md) for the code and icons derived from IntelliJ IDEA Community Edition.

The goal is that the Git workflow feels the same in both editors: the same keys, a commit window with checkboxes,
and a diff that shows exactly what IntelliJ would show.

![The Push Commits window](images/push.png)

![The diff viewer](images/diff.png)

## Install

Search for **Jetlag** in the Extensions view of VS Code, or build it yourself (see [Build and install](#build-and-install)).

## What is in it

**Commit tool window** (`Ctrl+K`, `Alt+0`) — changes and unversioned files with checkboxes, commit message,
Amend, *Commit* and *Commit and Push…*. Only the checked files are committed, whatever is staged in the index.

**Diff viewer** — a port of IntelliJ's side-by-side viewer:

- The comparison engine in `src/engine` is a line-by-line TypeScript port of IntelliJ's own
  (`platform/util/diff`: `ByLineRt`, `ByWordRt`, `ByCharRt`, `ChunkOptimizer`, the Myers/patience LCS, plus the
  `ComparisonManagerImpl` glue). It is checked against the real IntelliJ engine, see [Tests](#tests).
- Colors come from IntelliJ's color schemes; a changed block with word-level changes gets the paler line
  background and full-color words, as in IntelliJ.
- Curved connectors between the panes, line numbers on both sides of the divider, `»` to revert a change into
  the editable right side.
- Synchronized scrolling with IntelliJ's algorithm (anchor at one third of the height, no filler lines).
- Collapsed unchanged fragments with the wavy separator; a click reveals more context in three steps.
- Ignore whitespace policies, highlight modes (words, lines, split changes, characters), unified viewer.
- The right side of a local change is editable; edits are written to the file.

**Push Commits window** (`Ctrl+Shift+K`, or after *Commit and Push…*) — the outgoing commits of every repository
as `branch → remote : branch`, and the files changed by the selected commits; a double click opens their diff.
Click the target branch (or `F2`) to push to another branch, *Push tags*, and *Force Push* (with lease, after a
confirmation) under the arrow of the Push button. A rejected push is reported in the window, which stays open.

**Notifications** — like IntelliJ's balloons, as VS Code notifications: files committed, commits pushed, push
rejected (with *Update Project*), files updated by Update Project, fetch result with the number of incoming
commits, files rolled back, and merge conflicts whenever they appear (with *Show Conflicts* / *Open File*) or are
all resolved.

**Git menu** — IntelliJ's *Git* menu, in the same order, as a *Git* submenu in the context menu of the explorer
(a file, a folder or the project root), of the editor and of an editor tab, and behind the `…` of the commit window
and of the built-in Source Control view. ``Alt+` `` opens the same list as a popup.

A right-click anywhere in the commit window opens it too: on a file it applies to that file, anywhere else to the
whole project. *Update Project* and *Push* are also buttons in the title of the commit window. (VS Code does not let
an extension add items to the right-click menu of its icon in the activity bar.)

- *Commit File… / Commit Directory…*, *Add*, *Annotate with Git Blame*, *Show Diff*, *Compare with Revision…*,
  *Compare with Branch or Tag…*, *Show History*, *Show History for Selection*, *Show Current Revision*, *Rollback…*.
  On a folder or the project root they apply to everything below it: the history lists the commits that touched
  it, and a commit opens the files it changed there.
- *Push…*, *Pull…* (a window like IntelliJ's *Pull to branch*: remote, branch, and *Modify options* with
  `--rebase`, `--ff-only`, `--no-ff`, `--squash`, `--no-commit`, `--no-verify`),
  *Update Project…*, *Fetch*.
- *Merge…*, *Rebase…*, and while one of them is stopped on conflicts: *Resolve Conflicts…*, *Abort Merge*,
  *Continue / Skip / Abort Rebase*, *Abort Revert*, *Abort Cherry-Pick*.
- *Branches…* (``Ctrl+Shift+` ``): new branch, checkout of a tag or revision, and for every local and remote branch
  checkout, new branch from it, diff with the working tree, rebase onto it, merge it, pull from it, rename, delete.
- *New Branch…*, *New Tag…*, *Reset HEAD…* (soft, mixed, hard, keep), *Stash / Unstash Changes…*,
  *Manage Remotes…*, *Clone…*.

## Shortcuts

Taken from IntelliJ's default keymap (`$default.xml` and the VCS plugin descriptors).

| Key | Action | VS Code default it replaces |
| --- | --- | --- |
| `Ctrl+K` | Commit | prefix of all `Ctrl+K …` chords |
| `Ctrl+Shift+K` | Push | Delete Line |
| `Ctrl+T` | Update Project | Go to Symbol in Workspace |
| `Ctrl+Alt+Z` | Rollback | – |
| ``Alt+` `` | VCS operations popup | – |
| ``Ctrl+Shift+` `` | Branches | New Terminal |
| `Alt+9` / `Alt+0` | Git log / Commit window | – |
| `Ctrl+Alt+Shift+Down` / `Up` | Next / previous change in the editor | – |
| `F7` / `Shift+F7` | Next / previous difference (in the diff) | – |
| `Alt+Shift+Right` / `Left` | Next / previous file (in the diff) | – |
| `Ctrl+Alt+R` | Revert the change under the caret (in the diff) | – |
| `F4` | Jump to source (in the diff and the commit window) | – |

Inside the commit window: `Ctrl+D` or `Enter` show diff, `Space` toggle the checkbox, `Ctrl+Enter` commit,
`Ctrl+Alt+K` commit and push, `Alt+M` amend, `Ctrl+Alt+A` add to VCS, `Delete` delete.

Inside the push window: `Ctrl+Enter` push, `Esc` cancel, `F2` edit the target branch, `Ctrl+D`, `Enter` or `F4` on
a file show its diff.

To get one of the VS Code defaults back, remove the binding in *Keyboard Shortcuts* (search for `jetlag`).

## Build and install

```
npm install
npm run package          # builds dist/ and jetlag-<version>.vsix
code --install-extension jetlag-0.1.1.vsix
```

`npm run watch` rebuilds on change; press `F5` in VS Code to run the extension in a development host.

## Tests

```
node test/engine/golden.test.ts <cases-dir>    # engine against expected results of the real IntelliJ engine
node test/integration/run.mjs                  # the extension inside a real VS Code, on a temporary repository
```

The expected results for the engine test are produced by running IntelliJ's own classes from a local IntelliJ
installation (a small Java runner calling `ComparisonManagerImpl`), over pairs of file versions. The pairs are
taken from private repositories and are therefore not part of this repository; a case is a folder with `a.txt`,
`b.txt` and `expected.json`.

Result on 2026-12-03 against IntelliJ IDEA 2026.1.3: 743 cases (528 real file pairs, 215 synthetic edge cases) in all
16 combinations of ignore policy and highlight mode, 11,888 comparisons, 0 mismatches.

`test/harness/diff.html`, `commit.html` and `push.html` open the webviews in a plain browser, which is handy for
screenshots; `commit.html?test=1` and `push.html?test=1` also click through the window and report the result;
`revert.html` checks that reverting every change makes the right side equal to the left side.

## Not done yet

- Partial commits (checkboxes per changed block in the diff).
- Merge, Rebase, Branches, Reset and Manage Remotes ask their questions in VS Code's quick-pick list, not in
  dialogs drawn like IntelliJ's; Merge and Rebase take no extra options.
- VS Code does not let an extension add a top-level menu, so there is no *Git* entry in the menu bar.
- A full Git log tool window: `Alt+9` opens Git Graph when installed, otherwise the built-in source control graph.
- Three-way merge viewer, changelists, shelf.
- Syntax highlighting uses Monaco's bundled grammars, not the VS Code theme's token colors.
- The comparison runs in the webview's UI thread. Ordinary files take milliseconds; two large and entirely
  different texts in *Highlight characters* mode can block the view for a few seconds (IntelliJ computes in the
  background).
