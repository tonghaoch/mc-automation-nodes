import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkout, command } from '../nodes/sync-odsp-web/workspace.mjs';
import { sync } from '../nodes/sync-odsp-web/main.mjs';
import { prepare } from '../nodes/prepare-odsp-web-dependencies/main.mjs';
import { detect } from '../nodes/detect-killswitches/main.mjs';
import { graduate } from '../nodes/graduate-killswitches/main.mjs';

const ids = ['11111111-0000-0000-0000-000000000001', '22222222-0000-0000-0000-000000000002'];
const file = 'editor/src/Switches.ts';
const source = `// alex: the heading is not evidence
export function first() { return KillSwitch.isActivated('${ids[0]}', 'date', 'ALEX: first'); }
export const second = () => KillSwitch.isActivated(
  '${ids[1]}' /* 'date', 'alex@microsoft.com: second' */
);
export function other() { return KillSwitch.isActivated('33333333-0000-0000-0000-000000000003', 'malex: unrelated'); }
`;
const space = { name: 'example', repository: 'odsp-microsoft/odsp-web-codespaces' };

function fixture(t, failure) {
  const base = realpathSync(mkdtempSync(join(process.cwd(), '.fixture-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const origin = join(base, 'origin');
  const dir = join(base, 'workspace');
  const write = (path, data) => writeFileSync(join(dir, path), data);
  const git = (cwd, ...args) => command(cwd, 'git', args);
  mkdirSync(origin);
  git(origin, 'init', '--initial-branch=main');
  git(origin, 'config', 'user.name', 'Test');
  git(origin, 'config', 'user.email', 'test@example.org');
  git(origin, 'config', 'core.autocrlf', 'false');
  git(origin, 'commit', '--allow-empty', '-m', 'base');
  git(base, 'clone', '--local', origin, dir);
  git(dir, 'config', 'core.autocrlf', 'false');
  mkdirSync(join(origin, 'editor/src'), { recursive: true });
  writeFileSync(join(origin, file), source);
  writeFileSync(join(origin, 'editor/package.json'), JSON.stringify({ name: '@example/editor', scripts: { '_phase:test': 'unit' } }));
  writeFileSync(join(origin, 'rush.json'), '{"projects":[{"projectFolder":"editor","packageName":"@example/editor"},]}');
  git(origin, 'add', '.');
  git(origin, 'commit', '-m', 'Add wrappers');
  const calls = [];
  const canonical = 'https://onedrive.visualstudio.com/ODSP-Web/_git/odsp-web';
  const optimized = 'https://onedrive.visualstudio.com/ODSP-Web/_git/_optimized/odsp-web';
  const repo = checkout(dir, space, 'run-1', (cwd, exe, args, opts) => {
    calls.push(args);
    if (args[0] === 'remote') return args.includes('--push') ? canonical : optimized;
    if (['fetch', 'merge', 'ls-remote', 'push'].includes(args[0])) {
      assert.equal(opts.url, args[0] === 'push' ? canonical : optimized);
      assert.ok(!args.join(' ').includes('fixture-token'));
      opts = { ...opts, token: 'fixture-token' };
    }
    const result = command(cwd, exe, args, opts);
    if (failure === 'lost push' && args[0] === 'push') throw new Error('No push response');
    return result;
  });
  const before = repo.head();
  const { workspace } = sync(repo, { branch: 'main' });
  assert.notEqual(before, workspace.sha);
  const { candidates, evidence } = detect(repo, { workspace, alias: 'alex' }, base);
  assert.deepEqual(JSON.parse(readFileSync(evidence.path)), candidates);
  const inputs = { candidates, approved_targets: structuredClone(candidates), create_pr: false };
  let draft;
  const ado = {
    getToken: () => 'fixture-token',
    async request(url, options) {
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, 'Bearer fixture-token');
      calls.push([options.method, url]);
      if (url === 'https://dev.azure.com/onedrive/_apis/connectionData?api-version=7.1-preview') {
        return Response.json({ authenticatedUser: { id: 'demo', properties: { Account: { $value: 'demo@microsoft.com' } } } });
      }
      const api = 'https://dev.azure.com/onedrive/ODSP-Web/_apis/git/repositories/odsp-web/pullrequests';
      if (options.method === 'POST') {
        assert.equal(url, `${api}?api-version=7.1`);
        draft = JSON.parse(options.body);
        assert.equal(draft.isDraft, true);
        assert.equal(draft.targetRefName, 'refs/heads/main');
        if (failure === 'lost POST') throw new Error('No POST response');
        return Response.json({ pullRequestId: 42 });
      }
      assert.equal(url, `${api}/42?api-version=7.1`);
      return Response.json({ ...draft, pullRequestId: 42, status: 'active', createdBy: { id: 'demo' },
        lastMergeSourceCommit: { commitId: failure === 'wrong head' ? before : git(origin, 'rev-parse', draft.sourceRefName).trim() } });
    }
  };
  const execute = (cwd, exe, args) => {
    calls.push([exe, ...args]);
    assert.equal(exe, 'rush');
    if (args[0] === 'ks-killer') {
      assert.deepEqual(args, ['ks-killer', '--id', ids.join(','), '-p', '@example/editor']);
      write(file, source.slice(source.indexOf('export function other')));
      return ids.map(id => `Test-GridKillSwitch -KillSwitchId "${id}" -Global`).join('\n');
    }
    return 'Tests:  2 passed, 2 total';
  };
  return { repo, inputs, calls, execute, base, write, ado };
}

test('one fast-forward, direct argument and inline attribution, approval, local patch only', async t => {
  const { repo, inputs, calls, execute, base } = fixture(t);
  assert.deepEqual(inputs.candidates.targets.map(t => [t.name, t.line]), [['first', 2], ['second', 3]]);
  const result = await graduate(repo, inputs, base, execute);
  assert.equal(result.pr_url, '');
  assert.match(readFileSync(result.patch.path, 'utf8'), /-export function first/);
  assert.equal(calls.filter(([cmd]) => cmd === 'fetch').length, 1);
  assert.equal(calls.some(([cmd]) => ['push', 'GET', 'POST', 'pull'].includes(cmd)), false);
  assert.equal(repo.branch(), 'ks-preview/run-1');
});

test('reject modified, empty, stale or dirty scans before branching', async t => {
  const { repo, inputs, base, execute, write } = fixture(t);
  async function refuse(change, reason) {
    const altered = structuredClone(inputs);
    change(altered);
    await assert.rejects(graduate(repo, altered, base, execute), reason);
    assert.equal(repo.branch(), 'main');
  }
  await refuse(x => x.approved_targets.targets.pop(), /exact/);
  await refuse(x => { x.candidates.targets = x.approved_targets.targets = []; }, /nonempty/);
  await refuse(x => { x.candidates.workspace.sha = x.approved_targets.workspace.sha = 'a'.repeat(40); }, /SHA/);
  await refuse(x => { x.candidates.targets[0].guid = x.approved_targets.targets[0].guid = '--pr'; }, /differ/);
  write('local.txt', 'not part of the scan');
  await refuse(() => {}, /not clean/);
  assert.throws(() => sync(repo, { branch: 'main' }), /not clean/);
});

test('publish only the validated commit to a local Git remote and confirm the simulated draft', async t => {
  const { repo, inputs, base, execute, calls, ado } = fixture(t);
  const result = await graduate(repo, { ...inputs, create_pr: true }, base, execute, ado);
  assert.match(result.pr_url, /pullrequest\/42$/);
  assert.notEqual(result.validation_results.head, inputs.candidates.workspace.sha);
  assert.equal(repo.branch(), 'main');
  assert.equal(calls.filter(([cmd]) => cmd === 'push').length, 1);
  assert.equal(calls.filter(args => args.includes('POST')).length, 1);
});

test('refuse unexpected remotes, missing sign-in and pending Git operations before mutation', async t => {
  const { repo, inputs, base, execute, calls, write, ado } = fixture(t);
  const wrong = checkout(repo.dir, space, 'run-1', (cwd, exe, args, opts) => {
    if (args[0] === 'remote') return args.includes('--push') ? 'https://example.invalid/odsp-web' :
      'https://dev.azure.com/onedrive/ODSP-Web/_git/odsp-web';
    assert.notEqual(args[0], 'fetch');
    return command(cwd, exe, args, opts);
  });
  assert.throws(() => sync(wrong, { branch: 'main' }), /Unexpected ODSP-Web origin/);
  ado.request = async () => new Response('private response', { status: 401 });
  await assert.rejects(graduate(repo, { ...inputs, create_pr: true }, base, execute, ado), /^Error: ADO GET failed \(HTTP 401\)\.$/);
  assert.equal(repo.branch(), 'main');
  write('.git/MERGE_HEAD', repo.head());
  assert.throws(() => sync(repo, { branch: 'main' }), /MERGE_HEAD/);
  assert.equal(calls.filter(([cmd]) => cmd === 'fetch').length, 1);
  assert.ok(!calls.some(([cmd]) => ['switch', 'rush', 'push'].includes(cmd)));
});

for (const failure of ['lost push', 'lost POST', 'wrong head']) {
  test(`${failure} keeps the branch for inspection without replay`, async t => {
    const { repo, inputs, base, execute, calls, ado } = fixture(t, failure);
    await assert.rejects(graduate(repo, { ...inputs, create_pr: true }, base, execute, ado), /Check ADO for user\/demo\/graduate-ks-run-1 at [0-9a-f]{40}/);
    assert.equal(repo.branch(), 'user/demo/graduate-ks-run-1');
    assert.equal(calls.filter(([cmd]) => cmd === 'push').length, 1);
    assert.equal(calls.filter(([cmd]) => cmd === 'POST').length, failure === 'lost push' ? 0 : 1);
  });
}

for (const failure of ['skipped GUID', 'failed tests', 'zero tests', 'unapproved removal', 'incomplete save', 'mixed result']) {
  test(`${failure} prevents push and draft creation`, async t => {
    const { repo, inputs, base, execute, calls, write, ado } = fixture(t);
    await assert.rejects(graduate(repo, { ...inputs, create_pr: true }, base, (cwd, exe, args) => {
      if (args[0] === 'test' && failure === 'failed tests') throw new Error('test failed');
      if (args[0] === 'test' && failure === 'zero tests') return 'Tests: 0 passed';
      if (args[0] === 'test' && failure === 'mixed result') return 'Tests: 1 failed, 2 passed';
      const result = execute(cwd, exe, args);
      if (args[0] === 'ks-killer' && failure === 'incomplete save') return 'Graduated 2 KS successfully.\nError: could not save';
      if (args[0] === 'ks-killer' && failure === 'skipped GUID') write(file, source.replace(/^export function first.*$/m, ''));
      if (args[0] === 'ks-killer' && failure === 'unapproved removal') write(file, '');
      return result;
    }, ado), /incomplete removal|test failed|passing test count|Unexpected GUID|did not confirm/);
    assert.equal(calls.some(args => args[0] === 'push' || args.includes('POST')), false);
  });
}

test('uncaptured commands discard output but still report a failed process', () => {
  const run = code => command(process.cwd(), process.execPath, ['-e', code], { capture: false, label: 'rush install' });
  assert.equal(run('console.log("not a workflow output")'), undefined);
  assert.throws(() => run('console.error("private details"); process.exitCode = 7'), /^Error: rush install failed \(7\)\.$/);
});

test('prepare installs once on the synchronized checkout and stops on failure or drift', t => {
  const { repo, inputs, write } = fixture(t);
  const { workspace } = inputs.candidates;
  const calls = [];
  const install = (cwd, exe, args) => calls.push([cwd, exe, ...args]);
  assert.throws(() => prepare(repo, { workspace: { ...workspace, runId: 'other' } }, install), /Workspace or SHA/);
  assert.deepEqual(prepare(repo, { workspace }, install), { workspace });
  assert.deepEqual(calls, [[repo.dir, 'rush', 'install']]);
  assert.throws(() => prepare(repo, { workspace }, () => { throw new Error('rush install failed (1)'); }),
    error => error.message.includes('rush install failed (1)') && error.message.includes(workspace.sha));
  assert.throws(() => prepare(repo, { workspace }, () => write('rush.json', '{}')), /not clean/);
});

for (const template of ['killswitch-graduation', 'killswitch-graduation-inline']) {
  test(`${template} prepares before scanning and gates the exact scan and publication flag`, () => {
    checkTemplate(template);
  });
}

function checkTemplate(template) {
  const graph = JSON.parse(readFileSync(`example_workflows/${template}.json`));
  const node = id => graph.nodes.find(n => n.id === id);
  const sourceOf = (id, input) => {
    const index = node(id).inputs.findIndex(i => i.name === input);
    const [link, from, slot, to, dest] = graph.links.find(l => l[0] === node(id).inputs[index].link);
    assert.deepEqual([to, dest], [id, index]);
    assert.ok(node(from).outputs[slot].links.includes(link));
    return [node(from).type, node(from).outputs[slot].name];
  };
  assert.deepEqual(sourceOf(3, 'workspace'), ['McPrepareOdspWebDependencies', 'workspace']);
  assert.deepEqual(sourceOf(14, 'workspace'), ['McSyncOdspWeb', 'workspace']);
  for (const id of [2, 14, 3, 10]) {
    assert.equal(node(id).properties.aux_id, 'tonghaoch/mc-automation-nodes');
    assert.equal(node(id).properties.ver, 'v1.1.0');
  }
  const inline = template.endsWith('-inline');
  assert.deepEqual(sourceOf(5, 'skills'), [inline ? 'FactoryLoadSkillText' : 'FactoryLoadSkill', 'SKILLS']);
  assert.equal(node(4).widgets_values[0], inline ? readFileSync('skills/ks-analysis/SKILL.md', 'utf8')
    : 'tonghaoch/mc-automation-nodes/skills/ks-analysis');
  assert.deepEqual(sourceOf(10, 'approved_targets'), ['FactoryApproval', 'item']);
  assert.deepEqual(sourceOf(9, 'item'), sourceOf(10, 'candidates'));
  assert.deepEqual(sourceOf(10, 'create_pr'), sourceOf(8, 'values.a'));
  assert.equal(node(7).widgets_values[0], false);
  assert.equal(node(5).inputs.find(i => i.name === 'code').link, null);
  for (const id of [2, 14, 3, 5, 10]) assert.deepEqual(sourceOf(id, 'codespace'), ['FactoryLoadCodespace', 'CODESPACE']);
}
