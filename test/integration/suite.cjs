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

    const ext = vscode.extensions.getExtension('agrosmar.jetlag');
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

    // --- Git menu: branches, merge, history of a directory, pull, abort of a conflicting merge ---
    const ra = api.repoActions;
    const gitRepo = vscode.extensions.getExtension('vscode.git').exports.getAPI(1).repositories[0];
    await ra.createBranch(root, 'feature');
    assert.strictEqual(git('symbolic-ref', '--short', 'HEAD').trim(), 'feature');
    fs.writeFileSync(path.join(root, 'sub', 'feature.txt'), 'from the feature branch\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'feature: add a file');
    const branches = await api.git.listBranches(root);
    assert.deepStrictEqual(branches.filter(b => b.kind === 'local').map(b => b.name).sort(), ['feature', 'main']);
    assert.strictEqual(branches.find(b => b.current).name, 'feature');
    assert.ok(branches.some(b => b.kind === 'remote' && b.name === 'origin/main'));
    await ra.checkout(root, { name: 'main', kind: 'local' });
    assert.strictEqual(git('symbolic-ref', '--short', 'HEAD').trim(), 'main');
    step('new branch and checkout');

    await ra.mergeRef(root, 'feature');
    assert.ok(fs.existsSync(path.join(root, 'sub', 'feature.txt')), 'the merge brought the file in');
    const subLog = await api.git.dirLog(root, 'sub');
    assert.strictEqual(subLog[0].subject, 'feature: add a file');
    assert.deepStrictEqual(await api.git.filesOfCommit(root, subLog[0].hash, 'sub'), [{ status: 'A', path: 'sub/feature.txt' }]);
    assert.ok((await api.git.dirLog(root, '')).length >= 5, 'history of the project root');
    step('merge and history of a directory');

    // Someone else pushes a commit: Pull brings it in.
    const other = path.join(path.dirname(root), 'other');
    cp.execFileSync('git', ['clone', '-q', '-b', 'main', remoteDir, other]);
    const og = (...args) => cp.execFileSync('git', ['-c', 'user.name=Other', '-c', 'user.email=other@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: other, encoding: 'utf8' });
    fs.writeFileSync(path.join(other, 'remote.txt'), 'pushed by someone else\n');
    og('add', '-A');
    og('commit', '-q', '-m', 'remote: add a file');
    og('push', '-q', 'origin', 'HEAD:main');
    // Pull… opens the Pull window on the tracked branch; its Pull button hands over remote, branch and options.
    await ra.pull(vscode.Uri.file(root));
    const pullPanel = api.pullPanel();
    assert.ok(pullPanel, 'the Pull window is open');
    assert.strictEqual(pullPanel.state.branch, 'main');
    assert.strictEqual(pullPanel.state.remote, 'origin');
    assert.strictEqual(pullPanel.state.target, 'main');
    assert.ok(pullPanel.state.branches.origin.includes('main'));
    await pullPanel.onMessage({ type: 'pull', remote: 'origin', branch: 'main', options: ['no-ff'] });
    assert.strictEqual(api.pullPanel(), undefined, 'the Pull window closes');
    assert.strictEqual(git('log', '--format=%s', '-n1').trim().startsWith('Merge'), true, '--no-ff made a merge commit');
    assert.ok(fs.existsSync(path.join(root, 'remote.txt')), 'pull brought the remote file in');
    assert.strictEqual(git('log', '--format=%s', '-n1', 'origin/main').trim(), 'remote: add a file');
    step('pull window: remote, branch and options');

    // A merge that conflicts stops half-way; Abort Merge restores the branch.
    git('checkout', '-q', '-b', 'side', 'HEAD~1');
    fs.writeFileSync(path.join(root, 'remote.txt'), 'a different text on the side branch\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'side: same file, other content');
    await ra.checkout(root, { name: 'main', kind: 'local' });
    const beforeMerge = git('rev-parse', 'HEAD').trim();
    await ra.mergeRef(root, 'side');
    assert.strictEqual((await api.git.ongoingOperation(root)).merging, true);
    await waitFor('the conflict in the changes list', () => api.model.repos[0].changes.some(c => c.status === 'conflict'));
    await ra.ongoing('merging', 'Abort merge', ['merge', '--abort'], 'Merge aborted');
    assert.strictEqual((await api.git.ongoingOperation(root)).merging, false);
    assert.strictEqual(git('rev-parse', 'HEAD').trim(), beforeMerge);
    assert.strictEqual(git('status', '--porcelain').trim(), '');
    step('conflicting merge and abort');

    // The Git menu of the commit window: a right-click outside the files is a right-click on the whole project,
    // a right-click on a file row is that file. The commands get the data-vscode-context of the webview.
    fs.mkdirSync(path.join(root, 'fresh'));
    fs.writeFileSync(path.join(root, 'fresh', 'one.txt'), 'one\n');
    fs.writeFileSync(path.join(root, 'fresh', 'two.txt'), 'two\n');
    await api.actions.refreshGit();
    await waitFor('the new files in the changes list', () => api.model.repos[0].changes.filter(c => c.status === 'unversioned').length === 2);
    const one = api.model.repos[0].changes.find(c => c.path === 'fresh/one.txt');
    await vscode.commands.executeCommand('jetlag.add', { webview: 'jetlag.commitView', webviewSection: 'file', key: `${one.root} ${one.path}` });
    assert.strictEqual(git('status', '--porcelain').trim(), 'A  fresh/one.txt\n?? fresh/two.txt');
    await vscode.commands.executeCommand('jetlag.add', { webview: 'jetlag.commitView', webviewSection: 'project' });
    assert.strictEqual(git('status', '--porcelain').trim(), 'A  fresh/one.txt\nA  fresh/two.txt');
    git('commit', '-q', '-m', 'two new files');
    await api.actions.refreshGit();
    const ctxMenu = JSON.parse(fs.readFileSync(path.join(ext.extensionPath, 'package.json'), 'utf8')).contributes.menus['webview/context'];
    assert.ok(ctxMenu.some(i => i.submenu === 'jetlag.menu'), 'the Git menu is in the context menu of the commit window');
    step('Git menu of the commit window: file and whole project');

    // Every command of the Git menu is registered.
    const manifest = JSON.parse(fs.readFileSync(path.join(ext.extensionPath, 'package.json'), 'utf8'));
    const registered = new Set(await vscode.commands.getCommands(true));
    const missing = manifest.contributes.commands.map(c => c.command).filter(c => !registered.has(c));
    assert.deepStrictEqual(missing, []);
    assert.ok(manifest.contributes.menus['jetlag.menu'].length >= 30);
    step(`all ${manifest.contributes.commands.length} commands are registered`);

    fs.writeFileSync(out, JSON.stringify({ ok: true, steps }, null, 2));
  } catch (e) {
    fs.writeFileSync(out, JSON.stringify({ ok: false, steps, error: String(e && e.stack || e) }, null, 2));
    throw e;
  }
};
