import * as esbuild from 'esbuild';
import { rmSync } from 'node:fs';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

// A production build starts from an empty dist/, so that no development source maps end up in the package.
if (production) rmSync('dist', { recursive: true, force: true });

const common = { bundle: true, minify: production, sourcemap: !production, logLevel: 'info' };

const builds = [
  // Extension host
  { ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', platform: 'node', format: 'cjs', target: 'node20', external: ['vscode'] },
  // Diff viewer webview (Monaco + the ported IntelliJ comparison engine)
  {
    ...common, entryPoints: ['src/webview/diff/main.ts'], outfile: 'dist/diff.js', platform: 'browser', format: 'iife', target: 'es2022',
    loader: { '.ttf': 'dataurl', '.svg': 'text' },
  },
  // Monaco's editor worker
  { ...common, entryPoints: ['node_modules/monaco-editor/esm/vs/editor/editor.worker.js'], outfile: 'dist/editor.worker.js', platform: 'browser', format: 'iife', target: 'es2022' },
  // Commit tool window webview
  { ...common, entryPoints: ['src/webview/commit/main.ts'], outfile: 'dist/commit.js', platform: 'browser', format: 'iife', target: 'es2022', loader: { '.svg': 'text' } },
  // Push Commits window webview
  { ...common, entryPoints: ['src/webview/push/main.ts'], outfile: 'dist/push.js', platform: 'browser', format: 'iife', target: 'es2022', loader: { '.svg': 'text' } },
  // Pull window webview
  { ...common, entryPoints: ['src/webview/pull/main.ts'], outfile: 'dist/pull.js', platform: 'browser', format: 'iife', target: 'es2022' },
];

if (watch) {
  for (const b of builds) (await esbuild.context(b)).watch();
} else {
  await Promise.all(builds.map(b => esbuild.build(b)));
}
