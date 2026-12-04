# Third-party notices

## IntelliJ IDEA Community Edition

Copyright 2000-2026 JetBrains s.r.o. and contributors. Licensed under the Apache License, Version 2.0
(https://www.apache.org/licenses/LICENSE-2.0). Source: https://github.com/JetBrains/intellij-community,
tag `idea/261.25134.95` (IntelliJ IDEA 2026.1.3).

This project contains work derived from it:

- `src/engine/**` — a TypeScript port of the comparison engine: `platform/util/diff` (`com.intellij.util.diff`,
  `com.intellij.diff.comparison`, `com.intellij.diff.fragments`, `com.intellij.diff.util`) and parts of
  `platform/diff-impl/.../ComparisonManagerImpl.java`. Each file names the source it was ported from.
- `src/webview/diff/**` — reimplements the behavior of the side-by-side and unified diff viewers
  (`SimpleDiffViewer`, `SimpleDiffChangeUi`, `DiffDrawUtil`, `DiffDividerDrawUtil`, `DiffLineMarkerRenderer`,
  `DiffLineSeparatorRenderer`, `SyncScrollSupport`, `BaseSyncScrollable`, `FoldingModelSupport`,
  `PrevNextDifferenceIterableBase`, `DiffUtil`, `UnifiedDiffViewer`); the drawing and scrolling routines follow
  the originals closely.
- `resources/icons/*.svg`, `resources/activity-commit.svg` — icons from `platform/icons/src/expui`.
- Colors, default settings, UI strings and key bindings are taken from the bundled color schemes, registry,
  message bundles and keymaps.

## Monaco Editor

Copyright (c) Microsoft Corporation. Licensed under the MIT License. Bundled into `dist/diff.js`.
