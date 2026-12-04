// Runs inside a real VS Code extension host (see run.mjs). No test framework: plain asserts, results written to a file.
const assert = require('assert');
const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitFor(what, fn, timeout = 30000) {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${what}`);
    await sleep(200);
  }
}

exports.run = async function run() {
  const out = process.env.IDEA_GIT_TEST_OUT;
  const steps = [];
  const step = name => { steps.push(name); fs.writeFileSync(out, JSON.stringify({ ok: false, steps }, null, 2)); };
  try {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const git = (...args) => cp.execFileSync('git', args, { cwd: root, encoding: 'utf8' });

    const ext = vscode.extensions.getExtension('adiel-local.jetlag');
    assert.ok(ext, 'extension is installed');
    const api = await ext.activate();
    step('activated');

    // --- local changes ---
    const repo = await waitFor('changes in the model', () => {
      const r = api.model.repos[0];
      return r && r.changes.length >= 3 ? r : undefined;
    });
    const byPath = Object.fromEntries(repo.changes.map(c => [c.path, c.status]));
    assert.deepStrictEqual(byPath, { 'main.tf': 'modified', 'new file.txt': 'unversioned', 'old.txt': 'deleted', 'sub/nested.tf': 'modified' });
    step('status');

    // --- Ctrl+K: all tracked changes get checked, unversioned stay unchecked ---
    await vscode.commands.executeCommand('jetlag.commit');
    const included = [...api.commitView.included].map(k => k.split('\u0000')[1]).sort();
    assert.deepStrictEqual(included, ['main.tf', 'old.txt', 'sub/nested.tf']);
    step('ctrl+k includes tracked changes');

    // --- the diff webview really renders in VS Code (CSP, scripts, engine) ---
    const change = repo.changes.find(c => c.path === 'main.tf');
    await api.actions.showLocalDiff(change);
    const panel = await waitFor('diff panel', () => api.diffPanel());
    const rendered = await waitFor('diff webview to render', () => {
      const r = panel.lastRendered;
      return r && r.requestId === panel.currentRequestId ? r : undefined;
    });
    assert.strictEqual(panel.lastError, undefined, `webview error: ${panel.lastError}`);
    assert.strictEqual(rendered.differences, 2, 'two changed blocks in main.tf');
    step(`diff rendered (${rendered.differences} differences)`);

    // --- F7 and file navigation commands do not throw ---
    await vscode.commands.executeCommand('jetlag.diff.next');
    await vscode.commands.executeCommand('jetlag.diff.nextFile');
    const rendered2 = await waitFor('second file to render', () => {
      const r = panel.lastRendered;
      return r && r.requestId === panel.currentRequestId && panel.spec.path !== 'main.tf' ? r : undefined;
    });
    assert.strictEqual(panel.lastError, undefined, `webview error: ${panel.lastError}`);
    step(`next file rendered: ${panel.spec.path} (${rendered2.differences} differences)`);
    await vscode.commands.executeCommand('jetlag.diff.prevFile');
    await waitFor('first file again', () => panel.spec.path === 'main.tf' && panel.lastRendered.requestId === panel.currentRequestId);

    // --- an edit made in the right pane is written to the file ---
    const file = path.join(root, 'main.tf');
    const edited = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') + '# edited in the diff viewer\n';
    panel.applyEdit(edited);
    await waitFor('edit written to disk', () => fs.readFileSync(file, 'utf8').includes('# edited in the diff viewer'));
    step('edit from the diff pane saved');

    // --- commit only the checked files ---
    api.commitView.message = 'integration: commit checked files\n\nbody line';
    await api.commitView.commit(false);
    assert.strictEqual(git('log', '-1', '--format=%s').trim(), 'integration: commit checked files');
    assert.strictEqual(git('log', '-1', '--format=%b').trim(), 'body line');
    assert.deepStrictEqual(git('show', '--name-status', '--format=', 'HEAD').trim().split('\n').sort(), ['D\told.txt', 'M\tmain.tf', 'M\tsub/nested.tf']);
    assert.strictEqual(git('status', '--porcelain').trim(), '?? "new file.txt"');
    step('commit');

    // --- the open diff follows the changes list: the committed file is replaced by the remaining change ---
    await waitFor('diff to move to the remaining change', () => api.diffPanel() && api.diffPanel().spec.path === 'new file.txt');
    step('diff follows the changes list');

    // --- unversioned file: commit it on its own (git add happens implicitly) ---
    await waitFor('model refresh', () => api.model.repos[0].changes.length === 1);
    const unversioned = api.model.repos[0].changes[0];
    api.commitView.included.add(`${unversioned.root}\u0000${unversioned.path}`);
    api.commitView.message = 'integration: add new file';
    await api.commitView.commit(false);
    assert.strictEqual(git('status', '--porcelain').trim(), '');
    assert.strictEqual(git('show', '--name-status', '--format=', 'HEAD').trim(), 'A\tnew file.txt');
    step('commit unversioned file');
    await waitFor('diff to close when nothing is left', () => !api.diffPanel());
    step('diff closes when there are no changes');

    // --- partial selection + rollback ---
    fs.writeFileSync(path.join(root, 'main.tf'), 'changed again\n');
    fs.writeFileSync(path.join(root, 'sub', 'nested.tf'), 'nested changed again\n');
    const repo2 = await waitFor('new changes', () => {
      const r = api.model.repos[0];
      return r.changes.length === 2 ? r : undefined;
    });
    const main = repo2.changes.find(c => c.path === 'main.tf');
    api.commitView.included.clear();
    api.commitView.included.add(`${main.root}\u0000${main.path}`);
    api.commitView.message = 'integration: partial';
    await api.commitView.commit(false);
    assert.strictEqual(git('show', '--name-status', '--format=', 'HEAD').trim(), 'M\tmain.tf');
    assert.strictEqual(git('status', '--porcelain').trim(), 'M sub/nested.tf');
    step('commit one of two changed files');

    const nested = (await waitFor('one change left', () => (api.model.repos[0].changes.length === 1 ? api.model.repos[0] : undefined))).changes[0];
    await api.git.rollback(root, [nested]);
    assert.strictEqual(git('status', '--porcelain').trim(), '');
    step('rollback');

    // --- amend the message only ---
    api.commitView.included.clear();
    api.commitView.amend = true;
    api.commitView.message = 'integration: amended message';
    await api.commitView.commit(false);
    assert.strictEqual(git('log', '-1', '--format=%s').trim(), 'integration: amended message');
    assert.strictEqual(git('rev-list', '--count', 'HEAD').trim(), '4');
    step('amend');

    // --- history and outgoing info ---
    const log = await api.git.fileLog(root, 'main.tf');
    assert.strictEqual(log.length, 3);
    const outgoing = await api.git.outgoing(root);
    assert.strictEqual(outgoing.upstream, undefined);
    assert.strictEqual(outgoing.commits.length, 4);
    step('file history / outgoing commits');

    // --- Push Commits window: lists the outgoing commits with their files, pushes, reports a rejected push ---
    const remoteDir = path.join(path.dirname(root), 'remote.git');
    cp.execFileSync('git', ['init', '-q', '--bare', remoteDir]);
    git('remote', 'add', 'origin', remoteDir);
    await vscode.commands.executeCommand('jetlag.push');
    const pushPanel = await waitFor('push window', () => api.pushPanel());
    const shown = await waitFor('outgoing commits in the push window', () => (pushPanel.repos && pushPanel.repos[0].remote === 'origin' ? pushPanel.repos[0] : undefined));
    assert.strictEqual(shown.branch, 'main');
    assert.strictEqual(shown.target, 'main');
    assert.strictEqual(shown.isNew, true);
    assert.deepStrictEqual(shown.commits.map(c => c.subject), ['integration: amended message', 'integration: add new file', 'integration: commit checked files', 'initial']);
    assert.deepStrictEqual(shown.commits[1].files, [{ status: 'A', path: 'new file.txt' }]);
    assert.deepStrictEqual(shown.commits[2].files.map(f => `${f.status} ${f.path}`).sort(), ['D old.txt', 'M main.tf', 'M sub/nested.tf']);
    await waitFor('push webview to load in VS Code', () => pushPanel.ready);
    step('push window lists outgoing commits and their files');

    await pushPanel.push([root], false, false);
    assert.strictEqual(pushPanel.error, '', `push error: ${pushPanel.error}`);
    assert.strictEqual(git('ls-remote', 'origin', 'refs/heads/main').split('	')[0], git('rev-parse', 'HEAD').trim());
    assert.strictEqual(git('rev-parse', '--abbrev-ref', '@{u}').trim(), 'origin/main');
    assert.strictEqual(api.pushPanel(), undefined, 'the window closes after a successful push');
    step('push sets the upstream and closes the window');

    // The local branch diverges from the remote: a plain push is rejected and reported in the window, a force push goes through.
    git('commit', '-q', '--amend', '-m', 'integration: amended after the push');
    await vscode.commands.executeCommand('jetlag.push');
    const pushPanel2 = await waitFor('push window again', () => api.pushPanel());
    const shown2 = await waitFor('one outgoing commit', () => (pushPanel2.repos && pushPanel2.repos[0].commits.length === 1 ? pushPanel2.repos[0] : undefined));
    assert.strictEqual(shown2.isNew, false);
    await pushPanel2.push([root], false, false);
    assert.match(pushPanel2.error, /was rejected/);
    assert.strictEqual(api.pushPanel(), pushPanel2, 'the window stays open after a failed push');
    step('rejected push is reported in the window');
    await pushPanel2.push([root], false, true);
    assert.strictEqual(pushPanel2.error, '', `force push error: ${pushPanel2.error}`);
    assert.strictEqual(git('ls-remote', 'origin', 'refs/heads/main').split('	')[0], git('rev-parse', 'HEAD').trim());
    step('force push');

    fs.writeFileSync(out, JSON.stringify({ ok: true, steps }, null, 2));
  } catch (e) {
    fs.writeFileSync(out, JSON.stringify({ ok: false, steps, error: String(e && e.stack || e) }, null, 2));
    throw e;
  }
};
