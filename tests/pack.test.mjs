import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkout, command, parser } from '../nodes/sync-odsp-web/workspace.mjs';
import { sync } from '../nodes/sync-odsp-web/main.mjs';
import { prepare } from '../nodes/prepare-odsp-web-dependencies/main.mjs';
import { detect } from '../nodes/detect-killswitches/main.mjs';
import { executeGraduation } from '../nodes/graduate-killswitches/main.mjs';
import { advance } from '../nodes/check-ks-graduation/main.mjs';
import { snapshot } from '../nodes/check-ks-graduation/repair.mjs';
import { finish } from '../nodes/publish-ks-graduation/main.mjs';
import { analyze, identify } from '../nodes/graduate-flight/scan.mjs';
import { confirmKiller, executeGraduation as executeFlight, killerReport } from '../nodes/graduate-flight/main.mjs';
import { checkSource, checkTargets } from '../nodes/graduate-flight/policy.mjs';
import { applyEdits as applyFlightEdits } from '../nodes/check-flight-graduation/repair.mjs';
import { advance as advanceFlight } from '../nodes/check-flight-graduation/main.mjs';
import { finish as finishFlight } from '../nodes/publish-flight-graduation/main.mjs';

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

function fixture(t, failure, files = {}) {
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
  writeFileSync(join(origin, 'editor/src/legacy.scss'), '.legacy { color: red; }\n');
  writeFileSync(join(origin, 'editor/src/Switches.test.ts'), 'it("old mode", () => expect(first()).toBe(true));\n');
  writeFileSync(join(origin, 'editor/package.json'), JSON.stringify({ name: '@example/editor', scripts: { '_phase:test': 'unit', lint: 'lint' } }));
  mkdirSync(join(origin, 'other'));
  writeFileSync(join(origin, 'other/Unrelated.ts'), 'export const untouched = true;\n');
  writeFileSync(join(origin, 'rush.json'), '{"projects":[{"projectFolder":"editor","packageName":"@example/editor"},{"projectFolder":"other","packageName":"@example/other"},]}');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(origin, path, '..'), { recursive: true });
    writeFileSync(join(origin, path), text);
  }
  git(origin, 'add', '.');
  git(origin, 'commit', '-m', 'Add wrappers');
  const calls = [];
  const canonical = 'https://onedrive.visualstudio.com/ODSP-Web/_git/odsp-web';
  const optimized = 'https://onedrive.visualstudio.com/ODSP-Web/_git/_optimized/odsp-web';
  const repo = checkout(dir, space, 'run-1', (cwd, exe, args, opts) => {
    calls.push(args);
    if (args[0] === 'remote') return args.includes('--push') ? canonical : optimized;
    if (['fetch', 'merge', 'ls-remote', 'push'].includes(args[0]) || (args[0] === 'switch' && args.includes('--no-guess'))) {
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
  const telemetry = join(dir, 'common/temp/telemetry');
  mkdirSync(telemetry, { recursive: true });
  write('.git/info/exclude', 'common/temp/\n');
  let testRun = 0;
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
        if (draft.sourceRefName.includes('/graduate-flight-')) {
          assert.match(draft.title, /FoR Flight 60539/);
          assert.match(draft.description, /enabled behavior/);
          assert.doesNotMatch(draft.description, /KillSwitch|undefined/);
        }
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
    if (exe === 'rushx') {
      assert.equal(cwd, join(dir, 'editor'));
      assert.deepEqual(args, ['lint']);
      return '';
    }
    assert.equal(exe, 'rush');
    if (args[0] === 'ks-killer') {
      assert.deepEqual(args, ['ks-killer', '--id', ids.join(','), '-p', '@example/editor']);
      write(file, source.slice(source.indexOf('export function other')));
      if (failure !== 'no staging') repo.git('add', '.');
      return ids.map(id => `Test-GridKillSwitch -KillSwitchId "${id}" -Global`).join('\n');
    }
    if (args[0] === 'test') {
      writeFileSync(join(telemetry, `telemetry_${++testRun}.json`), JSON.stringify([{
        name: 'test', result: 'Succeeded', extraData: { '--only': args[2] },
        operationResults: { [`${args[2]} (test)`]: { result: 'SUCCESS', wasExecutedOnThisMachine: true } }
      }]));
      return '[test:jest] Tests finished:\n[test:jest]   Successes: 2\n[test:jest]   Failures: 0\n[test:jest]   Total: 2';
    }
    return '';
  };
  return { repo, inputs, calls, execute, base, write, ado };
}

test('X-Killer staging becomes the identical unstaged patch, but later staging still stops validation', async t => {
  const { repo, inputs, base, execute } = fixture(t);
  let staged;
  const { context } = await executeGraduation(repo, inputs, base, (...args) => {
    const result = execute(...args);
    if (args[2][0] === 'ks-killer') staged = repo.git('diff', '--cached', 'HEAD');
    return result;
  });
  assert.match(staged, /-export function first/);
  assert.equal(repo.git('diff', '--cached', 'HEAD'), '');
  assert.equal(repo.git('diff', 'HEAD'), staged);
  repo.git('add', file);
  assert.throws(() => advance(repo, { context, step: 'diagnose' }, base, execute), /Unexpected staged changes/);
  assert.equal(repo.git('diff', '--cached', 'HEAD'), staged);
});

for (const [scenario, expected] of [['mixed', /staged.*differ/i], ['outside', /out-of-scope/i], ['non-TS', /non-TypeScript/]]) {
  test(`leave the index and files intact for ${scenario} X-Killer output`, async t => {
    const { repo, inputs, base, execute, write, calls } = fixture(t);
    let index, worktree;
    await assert.rejects(executeGraduation(repo, inputs, base, (...args) => {
      const result = execute(...args);
      if (args[2][0] === 'ks-killer') {
        if (scenario === 'mixed') write(file, 'manual edit\n');
        else {
          write(scenario === 'outside' ? 'other/Unrelated.ts' : 'editor/src/legacy.scss', 'unrelated\n');
          repo.git('add', '.');
        }
        index = repo.git('diff', '--cached', 'HEAD');
        worktree = repo.git('diff', 'HEAD');
      }
      return result;
    }), expected);
    assert.equal(repo.git('diff', '--cached', 'HEAD'), index);
    assert.equal(repo.git('diff', 'HEAD'), worktree);
    assert.ok(!calls.some(([cmd]) => cmd === 'restore'));
  });
}

const read = file => JSON.parse(readFileSync(file.path, 'utf8'));
function response(dir, data) {
  const path = join(dir, 'agent.json');
  writeFileSync(path, JSON.stringify(data));
  return [{ path, mediaType: 'application/json' }];
}

const ks = { executeGraduation, advance, finish };

async function verified(repo, inputs, base, execute, ado, agent = () => ({}), flow = ks) {
  const dir = () => mkdtempSync(join(base, 'step-'));
  let { context, plan } = await flow.executeGraduation(repo, inputs, dir(), execute, ado);
  ({ context } = flow.advance(repo, { context, step: 'diagnose' }, dir(), execute));
  for (let round = 1; round <= 3; round++) {
    for (const step of ['apply', 'review']) {
      const state = read(context);
      const data = { id: state.id, ...(step === 'apply' ? { edits: [] } : { findings: [] }), ...agent(state, step, round) };
      ({ context } = flow.advance(repo, { context, step, response: response(dir(), data) }, dir(), execute));
    }
  }
  ({ context } = flow.advance(repo, { context, step: 'final' }, dir(), execute));
  return { context, plan };
}

async function graduate(repo, inputs, base, execute, ado, agent, flow = ks) {
  const result = await verified(repo, inputs, base, execute, ado, agent, flow);
  return flow.finish(repo, { ...inputs, ...result }, mkdtempSync(join(base, 'deliver-')), ado);
}

test('cleanup runs even on green and addresses lint and review feedback without repeating X-Killer', async t => {
  const { repo, inputs, base, execute, calls } = fixture(t);
  const style = 'editor/src/legacy.scss';
  const spec = 'editor/src/Switches.test.ts';
  let lint = 0;
  const result = await graduate(repo, inputs, base, (cwd, exe, args) => {
    if (exe === 'rushx' && ++lint === 2) {
      throw Object.assign(new Error('lint failed (1)'), { diagnostic: 'Switches.test.ts:1 unused first' });
    }
    return execute(cwd, exe, args);
  }, null, (state, step, round) => {
    if (round === 1 && step === 'apply') {
      assert.deepEqual(state.failures, []);
      assert.match(state.files[style], /\.legacy/);
      return { edits: [{ path: style, delete: true, reason: 'Only used by the removed view' }] };
    }
    if (round === 1) {
      assert.match(state.failures[0].diagnostic, /unused first/);
      return { findings: [{ path: spec, problem: 'Obsolete mock', fix: 'Assert retained behavior' }] };
    }
    if (round === 2 && step === 'apply') {
      assert.equal(state.findings[0].path, spec);
      return { edits: [{ path: spec, before: 'first()', after: 'other()', reason: 'Retain live coverage' }] };
    }
    if (round === 3) assert.equal(state.settled, true);
    return {};
  });
  assert.equal(lint, 4);
  assert.equal(calls.filter(c => c[1] === 'ks-killer').length, 1);
  assert.equal(existsSync(join(repo.dir, style)), false);
  assert.match(readFileSync(join(repo.dir, spec), 'utf8'), /expect\(other\(\)\)/);
  assert.ok(result.validation_results.paths.includes(style));
  assert.equal(result.validation_results.history.length, 3);
  assert.equal(read(result.evidence).history[0].findings[0].problem, 'Obsolete mock');
  assert.equal(read(result.evidence).history[2].passThrough, true);
});

test('failed build and then test diagnostics reach successive repairs before final validation', async t => {
  const { repo, inputs, base, execute } = fixture(t);
  let builds = 0, tests = 0;
  const run = (cwd, exe, args) => {
    if (args[0] === 'build' && args[2] === '@example/editor' && ++builds === 1) {
      throw Object.assign(new Error('build failed (1)'), { diagnostic: 'Switches.test.ts:1 error TS2304: Cannot find name first' });
    }
    if (args[0] === 'test' && ++tests === 1) {
      throw Object.assign(new Error('test failed (1)'), { diagnostic: 'FAIL Switches.test.ts: Expected true, Received false' });
    }
    return execute(cwd, exe, args);
  };
  const result = await graduate(repo, inputs, base, run, null, (state, step, round) => {
    if (step !== 'apply' || round === 3) return {};
    const first = round === 1;
    assert.match(state.failures[0].diagnostic, first ? /TS2304/ : /Expected true/);
    return { edits: [{ path: 'editor/src/Switches.test.ts', before: first ? 'first()' : 'toBe(true)',
      after: first ? 'other()' : 'toBe(false)', reason: 'Check retained behavior' }] };
  });
  assert.deepEqual([builds, tests], [4, 3]);
  assert.match(readFileSync(result.patch.path, 'utf8'), /expect\(other\(\)\).toBe\(false\)/);
});

test('Rush diagnostics keep the first useful compiler error without credential lines', () => {
  const run = code => command(process.cwd(), process.execPath, ['-e', code], { label: 'rush build', diagnostics: true });
  assert.throws(() => run('console.error("src/demo.ts:3 error TS1234\\nerror authorization: private");process.exitCode=1'),
    e => e.diagnostic === 'src/demo.ts:3 error TS1234');
  assert.throws(() => run('console.error("error ERR_PNPM_FETCH_403");process.exitCode=1'),
    e => !e.diagnostic && e.message.includes('failed (1)'));
  const path = '/workspaces/odsp-web/odsp-next/components/document-library/src/Toolbar/Actions/Item.tsx';
  const output = `${path}\n  4:3 error Unexpected token (https://example.invalid/rule)\nExpected: HTTP 401\nerror token=private`;
  assert.throws(() => run(`console.error(${JSON.stringify(output)});process.exitCode=1`),
    e => e.diagnostic?.includes(path) && e.diagnostic.includes('Unexpected token') && !/private|example.invalid/.test(e.diagnostic));
});

test('snapshot prioritizes changed files and reports oversized and non-UTF8 siblings', t => {
  const dir = realpathSync(mkdtempSync(join(process.cwd(), '.fixture-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'editor/src'), { recursive: true });
  const entries = ['a.snap', 'b.resx', 'Switches.ts'];
  writeFileSync(join(dir, 'editor/src/a.snap'), Buffer.alloc(12 * 1024 * 1024, 65));
  writeFileSync(join(dir, 'editor/src/b.resx'), Buffer.from([255, 254, 0, 1]));
  writeFileSync(join(dir, file), 'export const sample = "\uFFFD";');
  const repo = { dir, git: () => entries.map(f => `100644 blob sample\teditor/src/${f}`).join('\0') };
  const state = { approved: { workspace: { sha: 'test' } }, scope: ['editor'], failures: [] };
  snapshot(repo, state, { paths: [file], projectOf: () => ({ projectFolder: 'editor' }), text: 'diff' });
  assert.deepEqual(Object.keys(state.files), [file]);
  assert.equal(state.omitted, 2);
});

test('whitespace failures are repairable before final checks and a mistaken deletion can be restored', async t => {
  const { repo, inputs, base, execute, write } = fixture(t);
  const style = 'editor/src/legacy.scss';
  const result = await graduate(repo, inputs, base, (cwd, exe, args) => {
    const output = execute(cwd, exe, args);
    if (args[0] === 'ks-killer') {
      write(file, readFileSync(join(repo.dir, file), 'utf8').trimEnd() + '  \n');
      repo.git('add', file);
    }
    return output;
  }, null, (state, step, round) => {
    if (step === 'apply' && round === 1) {
      assert.match(state.failures[0].diagnostic, /trailing whitespace/);
      return { edits: [{ path: file, before: '; }  \n', after: '; }\n', reason: 'Trim whitespace' },
        { path: style, delete: true, reason: 'No direct references' }] };
    }
    if (step === 'review' && round === 1) return { findings: [{ path: style, problem: 'Shared caller', fix: 'Restore' }] };
    if (step === 'apply' && round === 2) return { edits: [{ path: style, restore: true, reason: 'Shared caller' }] };
    return {};
  });
  assert.equal(readFileSync(join(repo.dir, style), 'utf8'), '.legacy { color: red; }\n');
  assert.deepEqual(result.validation_results.paths, [file]);
});

test('refuse stale replies, paths outside the snapshot, disabling tests and workspace drift before writing', async t => {
  const { repo, inputs, base, execute, write } = fixture(t);
  const initial = await executeGraduation(repo, inputs, base, execute);
  const { context } = advance(repo, { context: initial.context, step: 'diagnose' }, mkdtempSync(join(base, 'check-')), execute);
  const { id } = read(context);
  const attempt = data => advance(repo, { context, step: 'apply', response: response(base, data) }, base, execute);
  assert.throws(() => attempt({ id: 'stale', edits: [] }), /stale/i);
  const edit = { path: 'editor/src/Switches.test.ts', before: 'it(', after: 'it.skip(', reason: 'disable' };
  assert.throws(() => attempt({ id, edits: [edit] }), /suppress|skip/i);
  assert.throws(() => attempt({ id, edits: [{ ...edit, before: '("old mode"', after: '.skip("old mode"' }] }), /suppress|skip/i);
  assert.throws(() => attempt({ id, edits: [{ ...edit, path: '../rush.json' }] }), /scope|snapshot/i);
  assert.throws(() => attempt({ id, edits: [{ ...edit, path: 'editor/package.json' }] }), /scope|snapshot/i);
  assert.throws(() => attempt({ id, edits: [{ ...edit, before: 'missing', after: 'other' }] }), /exact match/);
  assert.throws(() => attempt({ id, edits: [{ path: 'editor/src/legacy.scss', delete: true, reason: 'unused' },
    { ...edit, path: '../outside' }] }), /scope|snapshot/i);
  assert.ok(existsSync(join(repo.dir, 'editor/src/legacy.scss')));
  await assert.rejects(finish(repo, { ...inputs, context }, base), /final/i);
  write(file, 'manual change');
  assert.throws(() => attempt({ id, edits: [] }), /drift|changed|incomplete/i);
  assert.equal(readFileSync(join(repo.dir, file), 'utf8'), 'manual change');
});

test('three unresolved review rounds retain the branch and cannot publish', async t => {
  const { repo, inputs, base, execute, calls, ado } = fixture(t);
  await assert.rejects(graduate(repo, { ...inputs, create_pr: true }, base, execute, ado,
    (_, step, round) => step === 'review' && round === 1 ? { findings: [{ path: file, problem: 'Legacy branch', fix: 'Remove it' }] } : {}),
  /unresolved|exhausted/i);
  assert.equal(repo.branch(), 'user/demo/graduate-ks-run-1');
  assert.ok(!calls.some(c => c[0] === 'push' || c[0] === 'POST'));
});

test('no Draft after a changed approval, publication choice, identity or post-validation patch', async t => {
  const { repo, inputs, base, execute, calls, ado, write } = fixture(t);
  const scope = { ...inputs, create_pr: true };
  const { context } = await verified(repo, scope, base, execute, ado);
  await assert.rejects(finish(repo, { ...scope, context, approved_targets: {} }, base, ado), /Approval/);
  await assert.rejects(finish(repo, { ...scope, context, create_pr: false }, base, ado), /publication choice/);
  const other = { ...ado, request: async () => Response.json({
    authenticatedUser: { id: 'different', properties: { Account: { $value: 'demo@microsoft.com' } } }
  }) };
  await assert.rejects(finish(repo, { ...scope, context }, base, other), /identity changed/);
  write(file, `${readFileSync(join(repo.dir, file), 'utf8')}\nexport const manual = true;\n`);
  await assert.rejects(finish(repo, { ...scope, context }, base, ado), /Final patch changed/);
  assert.ok(!calls.some(([cmd]) => ['push', 'POST', 'commit'].includes(cmd)));
});

test('a failure on the final recheck cannot publish an earlier passing patch', async t => {
  const { repo, inputs, base, execute, calls, ado } = fixture(t);
  let count = 0;
  await assert.rejects(graduate(repo, { ...inputs, create_pr: true }, base, (cwd, exe, args) => {
    if (args[0] === 'test' && ++count === 2) throw Object.assign(new Error('failed'), { diagnostic: 'FAIL stale candidate' });
    return execute(cwd, exe, args);
  }, ado), /Final validation failed/);
  assert.equal(count, 2);
  assert.ok(!calls.some(([cmd]) => ['push', 'POST', 'commit'].includes(cmd)));
});

test('Sync requires both permissions off main and preserves staged, unstaged and untracked work', t => {
  const { repo, write, calls } = fixture(t);
  const branch = 'feature/unfinished';
  repo.git('switch', '-c', branch);
  write('.git/info/exclude', 'ignored.tmp\n');
  write('ignored.tmp', 'untouched');
  write(file, 'staged\n');
  repo.git('add', file);
  write(file, 'unstaged\n');
  write('notes.txt', 'untracked');
  const dirty = repo.git('status', '--porcelain');
  const options = { branch: 'main', allow_switch_to_main: true, stash_changes: true };
  calls.length = 0;
  assert.throws(() => sync(repo, { branch: 'main' }), /main/);
  assert.throws(() => sync(repo, { ...options, allow_switch_to_main: false }), /main/);
  assert.throws(() => sync(repo, { ...options, stash_changes: false }), /not clean/);
  assert.throws(() => sync(repo, { ...options, stash_changes: 'false' }), /boolean/);
  assert.equal(repo.branch(), branch);
  assert.equal(repo.git('status', '--porcelain'), dirty);
  assert.ok(!calls.some(([cmd]) => ['stash', 'switch', 'fetch'].includes(cmd)));

  const result = sync(repo, options);
  assert.equal(result.workspace.branch, 'main');
  assert.equal(repo.branch(), 'main');
  assert.equal(repo.git('status', '--porcelain'), '');
  assert.equal(readFileSync(join(repo.dir, 'ignored.tmp'), 'utf8'), 'untouched');
  assert.equal(result.stash_sha, repo.git('rev-parse', 'refs/stash').trim());
  assert.match(repo.git('stash', 'list'), /run-1/);
  repo.git('switch', branch);
  repo.git('stash', 'apply', '--index', result.stash_sha);
  assert.equal(repo.git('status', '--porcelain'), dirty);
  assert.equal(repo.git('show', `:${file}`), 'staged\n');
  assert.equal(readFileSync(join(repo.dir, file), 'utf8'), 'unstaged\n');
  assert.equal(readFileSync(join(repo.dir, 'notes.txt'), 'utf8'), 'untracked');
});

test('Sync can stash on main or switch a clean preview independently without replacing a previous stash', t => {
  const { repo, write } = fixture(t);
  write('draft.txt', 'first');
  const first = sync(repo, { branch: 'main', stash_changes: true });
  assert.equal(repo.git('show', `${first.stash_sha}^3:draft.txt`), 'first');
  repo.git('switch', '-c', 'ks-preview/previous');
  const next = sync(repo, { branch: 'main', allow_switch_to_main: true });
  assert.equal(next.stash_sha, '');
  assert.equal(repo.branch(), 'main');
  assert.equal(repo.git('rev-parse', 'refs/stash').trim(), first.stash_sha);
});

test('Sync stops before switching on an unfinished operation, a failed stash, or detached HEAD', t => {
  const { repo, write, calls } = fixture(t);
  const options = { branch: 'main', allow_switch_to_main: true, stash_changes: true };
  repo.git('switch', '--detach');
  assert.throws(() => sync(repo, options), /local branch/);
  repo.git('switch', '-c', 'work');
  write('notes.txt', 'keep');
  calls.length = 0;
  const offline = { ...repo, authenticatedGit: () => { throw new Error('fetch failed'); } };
  assert.throws(() => sync(offline, options), /fetch failed/);
  assert.equal(repo.branch(), 'work');
  assert.equal(readFileSync(join(repo.dir, 'notes.txt'), 'utf8'), 'keep');
  const failing = { ...repo, git: (cmd, ...args) => {
    if (cmd === 'stash') throw new Error('stash failed');
    return repo.git(cmd, ...args);
  } };
  assert.throws(() => sync(failing, options), /stash failed/);
  assert.ok(!calls.some(([cmd]) => ['stash', 'switch'].includes(cmd)));
  calls.length = 0;
  write('.git/MERGE_HEAD', repo.head());
  assert.throws(() => sync(repo, options), /MERGE_HEAD/);
  assert.equal(repo.branch(), 'work');
  assert.equal(readFileSync(join(repo.dir, 'notes.txt'), 'utf8'), 'keep');
  assert.ok(!calls.some(([cmd]) => ['stash', 'switch', 'fetch'].includes(cmd)));
});

test('Sync refuses to overwrite ignored files when switching and keeps the backup if switching fails', t => {
  const { repo, write } = fixture(t);
  repo.git('switch', '-c', 'older', 'HEAD^');
  write('.git/info/exclude', 'rush.json\n');
  write('rush.json', 'ignored local settings');
  write('notes.txt', 'saved before switch');
  assert.throws(() => sync(repo, { branch: 'main', allow_switch_to_main: true, stash_changes: true }), /git switch failed/);
  assert.equal(repo.branch(), 'older');
  assert.equal(readFileSync(join(repo.dir, 'rush.json'), 'utf8'), 'ignored local settings');
  assert.equal(repo.git('show', 'refs/stash^3:notes.txt'), 'saved before switch');
});

test('one fast-forward, direct argument and inline attribution, approval, local patch only', async t => {
  const { repo, inputs, calls, execute, base } = fixture(t, 'no staging');
  assert.deepEqual(inputs.candidates.targets.map(t => [t.name, t.line]), [['first', 2], ['second', 3]]);
  const result = await graduate(repo, inputs, base, execute);
  assert.equal(result.pr_url, '');
  assert.match(readFileSync(result.patch.path, 'utf8'), /-export function first/);
  assert.equal(calls.filter(([cmd]) => cmd === 'fetch').length, 1);
  assert.ok(!calls.some(([cmd]) => cmd === 'restore'));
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
      const result = execute(cwd, exe, args);
      if (args[0] === 'test' && failure === 'zero tests') return 'Tests: 0 passed';
      if (args[0] === 'test' && failure === 'mixed result') return 'Tests: 1 failed, 2 passed';
      if (args[0] === 'ks-killer' && failure === 'incomplete save') return 'Graduated 2 KS successfully.\nError: could not save';
      if (args[0] === 'ks-killer' && failure === 'skipped GUID') write(file, source.replace(/^export function first.*$/m, ''));
      if (args[0] === 'ks-killer' && failure === 'unapproved removal') write(file, '');
      if (args[0] === 'ks-killer') repo.git('add', file);
      return result;
    }, ado), /incomplete removal|test failed|passing test count|Unexpected GUID|did not confirm/);
    if (['skipped GUID', 'unapproved removal', 'incomplete save'].includes(failure)) {
      assert.equal(repo.git('diff', '--cached', '--name-only').trim(), file);
    }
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

const flightFlow = { executeGraduation: executeFlight, advance: advanceFlight, finish: finishFlight };
const flightFile = 'editor/src/Flights.ts';
const registry = 'odsp-common/ecs-flight/src/EcsClientFlights.json';
const manifest = { 'Demo Feature': 0, 'Demo Feature v2': 1, NotInCode: 2 };
const forCall = '_SPFlight.isEnabled(60539 /* new toolbar */)';
const ecsCall = "_SPFlight.isEcsFlightEnabled('Demo Feature')";
const flightSource = `import { _SPFlight } from '@microsoft/sp-core-library';
import { isEcsFlightEnabled as active } from '@msinternal/ecs-flight';
export function showToolbar() { return ${forCall}; }
export const old = () => readState() && !${ecsCall};
export const modern = () => active("Demo Feature") && _SPFlight.isEcsFlightEnabled('Demo Feature v2');
`;
const killerResult = `Graduated 1 Flight(s) successfully.
| 60539 | showToolbar | ${flightFile} |
Running prettier...`;

function flightFixture(t, flight, create_pr = false, files = {}) {
  const f = fixture(t, null, {
    [flightFile]: flightSource, [registry]: JSON.stringify(manifest),
    'editor/src/Flights.test.ts': `test("fixture only", () => expect(active('NotInCode')).toBe(false));\n`,
    ...files
  });
  f.inputs = { workspace: f.inputs.candidates.workspace, flight, create_pr };
  f.calls.length = 0;
  return f;
}

test('Flight resolves one exact name or number, never a manifest bit, partial match or list', () => {
  assert.deepEqual(identify(' 60539 ', manifest), { kind: 'FoR', id: '60539' });
  assert.deepEqual(identify('Demo Feature', manifest), { kind: 'ECS', id: 'Demo Feature' });
  for (const value of [null, 60539, '', ' ', '0', '060539', '60539,60540', '60539 60540', '--pr', 'demo feature', 'Demo', 'toString']) {
    assert.throws(() => identify(value, manifest), /one FoR|number|exact ECS/);
  }
  assert.throws(() => identify('60539', { '60539': 0 }), /Ambiguous/);
});

test('Flight binds imports and literal constants, rejects shadowing and avoids consuming side effects', () => {
  const ts = parser(process.cwd());
  const source = `import { _SPFlight as gate } from '@microsoft/sp-core-library';
enum Features { First = 60539, Second = 60540 }
const key = 'Demo Feature';
export function showIt() { return gate.isEnabled(Features.First); }
export class Options { static first() { return gate.isEcsFlightEnabled(key); } }`;
  const info = (code, id = 'Demo Feature') => analyze(ts, flightFile, code, identify(id, manifest));
  assert.equal(info(source, '60539').targets[0].name, 'showIt');
  assert.equal(info(source).targets[0].name, 'first');
  const mixed = source.replace("'Demo Feature'", "('Demo Feature' as const)") + "\ngate.isEcsFlightEnabled('Demo Feature');";
  assert.equal(info(mixed).targets.length, 2);
  for (const exposed of [source.replace('enum Features', 'export enum Features'), `${source}\nexport { Features };`]) {
    assert.throws(() => info(exposed, '60539'), /unsupported/i);
  }
  for (const code of [
    source.replace('static first()', 'static first(gate)'),
    source.replace('@microsoft/sp-core-library', 'another-module'),
    source.replace('const key', 'let key'),
    source.replace('isEcsFlightEnabled(key)', 'isEcsFlightEnabled(key, mutate())'),
    source.replace('gate.isEcsFlightEnabled', 'gate?.isEcsFlightEnabled')
  ]) assert.throws(() => info(code), /unsupported/i);
});

test('Flight catches disabled direct results and changes to the polarity of a sibling gate', () => {
  const repo = { dir: process.cwd() };
  const ts = parser(repo.dir);
  const flight = identify('60539', manifest);
  const source = `import { _SPFlight } from '@microsoft/sp-core-library';
export function allow() { return ${forCall}; }
export const legacy = () => !${forCall};
export const both = () => ${forCall} && _SPFlight.isEnabled(12345);
`;
  const approved = { flight, targets: analyze(ts, flightFile, source, flight).targets };
  const enabled = source.replace(`return ${forCall};`, 'return true;').replace(`!${forCall}`, 'false').replace(`${forCall} && `, '');
  checkSource(repo, approved, flightFile, source, enabled);
  for (const wrong of [enabled.replace('return true;', 'return false;'), enabled.replace('=> false;', '=> true;')]) {
    assert.throws(() => checkSource(repo, approved, flightFile, source, wrong), /enabled behavior/);
  }
  const negated = enabled.replace('=> _SPFlight', '=> !_SPFlight');
  assert.throws(() => checkSource(repo, approved, flightFile, enabled, negated), /Unapproved control/);
  assert.throws(() => checkSource(repo, approved, flightFile, enabled, enabled.replace('12345);', '12345) === false;')), /Unapproved control/);
});

test('Flight checks same-named local results independently in each branch', () => {
  const repo = { dir: process.cwd() };
  const flight = identify('Demo Feature', manifest);
  const source = `import { isEcsFlightEnabled as active } from '@msinternal/ecs-flight';
export function choose(positive: boolean) {
  if (positive) { const on = active('Demo Feature'); return on; }
  else { const on = !active('Demo Feature'); return on; }
}`;
  const approved = { flight, targets: analyze(parser(repo.dir), flightFile, source, flight).targets };
  const enabled = source.replaceAll("active('Demo Feature')", 'true');
  checkSource(repo, approved, flightFile, source, enabled);
  for (const wrong of [enabled.replace('= true', '= false'), enabled.replace('!true', 'true')]) {
    assert.throws(() => checkSource(repo, approved, flightFile, source, wrong), /enabled behavior/);
  }
});

test('Flight refuses rather than partially graduating a key also passed indirectly', () => {
  const ts = parser(process.cwd());
  const flight = identify('Demo Feature', manifest);
  for (const indirect of [
    `_SPFlight['isEcsFlightEnabled']('Demo Feature');`,
    `const flag = _SPFlight.isEcsFlightEnabled; flag('Demo Feature');`,
    `const name = 'Demo Feature'; active(name); active(name ?? 'other');`,
    `const name = 'Demo Feature'; active(name); export { name };`
  ]) assert.throws(() => analyze(ts, flightFile, flightSource + indirect, flight), /unsupported|ambiguous/i, indirect);
});

test('Flight rejects incomplete or failed FoR output even if the command exits zero', () => {
  const plan = { flight: { id: '60539' }, targets: [{ path: flightFile, reportedName: 'showToolbar' }] };
  const confirm = output => confirmKiller(killerReport(output, plan.flight.id), plan);
  confirm(killerResult.replace(flightFile, `../${flightFile}`));
  confirm(killerResult.replace(`showToolbar | ${flightFile}`, `show | ${flightFile} |\n| | Toolbar |`));
  for (const output of [
    'Flight ID not found: 60539', 'No Flight found.', killerResult.replace('60539', '605390'),
    killerResult.replace(flightFile, 'other/Unknown.ts'), killerResult.replace('Running prettier...', ''),
    killerResult.replace(flightFile, `archive/${flightFile}`), killerResult.replace('showToolbar', 'otherGate'),
    killerResult.replace('Graduated 1', 'Graduated 2'),
    `${killerResult}\nError: save failed`, `${killerResult}\nFailed to run prettier.`,
    `Flight can only be graduated locally: 60539\n${killerResult}`
  ]) assert.throws(() => confirm(output), /did not confirm FoR 60539/);
});

test('Flight ECS replaces only matching calls, rechecks repairs and leaves the manifest and Draft alone', async t => {
  const { repo, inputs, base, execute, calls } = flightFixture(t, 'Demo Feature', false, {
    'editor/src/__mocks__/Gate.ts': flightSource.replaceAll('Demo Feature', 'NotInCode'),
    'editor/src/__fixtures__/Gate.ts': flightSource.replaceAll('Demo Feature', 'NotInCode')
  });
  await assert.rejects(executeFlight(repo, { ...inputs, flight: 'NotInCode' }, base, execute), /No supported ECS application call/);
  await assert.rejects(executeFlight(repo, { ...inputs, create_pr: 'true' }, base, execute), /Draft/);
  await assert.rejects(executeFlight(repo, { ...inputs, workspace: { ...inputs.workspace, sha: 'a'.repeat(40) } }, base, execute), /SHA/);
  assert.equal(repo.branch(), 'main');
  const result = await graduate(repo, inputs, base, execute, null, (state, step, round) => {
    if (step !== 'apply' || round !== 1) return {};
    assert.deepEqual(state.plan.flight, { kind: 'ECS', id: 'Demo Feature' });
    assert.equal(state.plan.targets.length, 2);
    const text = state.files[flightFile];
    assert.equal(text, flightSource.replace(ecsCall, 'true').replace('active("Demo Feature")', 'true'));
    return { edits: [{ path: flightFile, before: 'true && _SPFlight.', after: '_SPFlight.', reason: 'Keep sibling gate' }] };
  }, flightFlow);
  assert.equal(repo.branch(), 'flight-preview/run-1');
  assert.equal(result.pr_url, '');
  assert.deepEqual(result.validation_results.paths, [flightFile]);
  assert.equal(readFileSync(join(repo.dir, registry), 'utf8'), JSON.stringify(manifest));
  assert.equal(read(result.evidence).history[0].edits.length, 1);
  assert.equal(calls.filter(c => c[1] === 'test').length, 3);
  assert.ok(!calls.some(c => ['push', 'POST', 'commit'].includes(c[0]) || c.includes('flight-killer') || c.includes('ks-killer')));
});

const odbSource = `import { FeatureOverrides } from '@msinternal/utilities-features';
export function isWikiEnabled() { return FeatureOverrides.isFeatureEnabled({ ODB: 63298 }); }
`;

test('Flight 63298 reaches Flight-Killer without a source scan and surfaces a zero-exit missing result', async t => {
  const { repo, inputs, base, calls } = flightFixture(t, '63298', false, { [flightFile]: odbSource });
  const commands = [];
  await assert.rejects(executeFlight(repo, inputs, base, (cwd, exe, args) => {
    commands.push([exe, ...args]);
    if (args[0] === 'flight-killer') {
      assert.equal(repo.branch(), 'flight-preview/run-1');
      assert.ok(!calls.some(([cmd, spec]) => cmd === 'grep' || (cmd === 'show' && spec.endsWith('.ts'))));
      return 'Flight ID not found: 63298\nNo Flight found for all IDs.';
    }
    return '';
  }), /Flight-Killer.*63298.*No Flight found/i);
  assert.deepEqual(commands, [['rush', 'build', '-t', '@msinternal/x-killer'], ['rush', 'flight-killer', '--id', '63298']]);
  assert.equal(repo.git('diff', 'HEAD'), '');
  assert.ok(!calls.some(([cmd]) => ['grep', 'push', 'POST', 'commit', 'restore'].includes(cmd)));
});

test('Flight 63298 accepts a matching ODB removal only from Flight-Killer and binds delivery to that run', async t => {
  const { repo, inputs, base, write, calls, execute, ado } = flightFixture(t, '63298', false, { [flightFile]: odbSource });
  const result = await verified(repo, inputs, base, (cwd, exe, args) => {
    if (args[0] !== 'flight-killer') return execute(cwd, exe, args);
    assert.deepEqual(args, ['flight-killer', '--id', '63298']);
    assert.ok(!calls.some(([cmd]) => cmd === 'grep'));
    write(flightFile, odbSource.replace('FeatureOverrides.isFeatureEnabled({ ODB: 63298 })', 'true'));
    repo.git('add', flightFile);
    return killerResult.replace('60539', '63298').replace('showToolbar', 'isWikiEnabled');
  }, ado, undefined, flightFlow);
  const { plan } = result;
  assert.equal(plan.flight.id, '63298');
  assert.equal(plan.targets[0].path, flightFile);
  await assert.rejects(finishFlight(repo, { ...result, create_pr: true }, base, ado), /publication choice/i);
  const changed = structuredClone(plan);
  changed.flight.id = '12345';
  await assert.rejects(finishFlight(repo, { ...result, plan: changed, create_pr: false }, base, ado), /changed/i);
  const delivery = await finishFlight(repo, { ...result, create_pr: false }, base, ado);
  assert.equal(delivery.pr_url, '');
  assert.deepEqual(read(delivery.evidence).plan, plan);
  assert.ok(!calls.some(([cmd]) => ['GET', 'POST', 'push', 'commit'].includes(cmd)));
});

test('Flight rejects a report that missed an unchanged ODB call in another file', async t => {
  const { repo, inputs, base, execute, calls, write } = flightFixture(t, '60539', false, {
    'editor/src/OtherGate.ts': odbSource.replace('63298', '60539')
  });
  await assert.rejects(executeFlight(repo, inputs, base, (cwd, exe, args) => {
    if (args[0] !== 'flight-killer') return execute(cwd, exe, args);
    write(flightFile, flightSource.replace(forCall, 'true'));
    repo.git('add', flightFile);
    return killerResult;
  }), /60539 remains in editor\/src\/OtherGate\.ts/);
  assert.equal(repo.git('diff', '--cached', '--name-only').trim(), flightFile);
  assert.ok(!calls.some(([cmd]) => ['restore', 'push', 'POST'].includes(cmd)));
});

const consumer = 'other/src/Consumer.ts';
const consumerSource = `import { showToolbar } from '@example/editor';\nexport const visible = showToolbar();\n`;

test('Flight includes untouched wrapper consumers in repair and validation, not mere text matches', async t => {
  const { repo, inputs, base, execute, write } = flightFixture(t, '60539', false, {
    [consumer]: consumerSource,
    'other/package.json': JSON.stringify({ name: '@example/other', scripts: { '_phase:test': 'unit' } }),
    'other/src/Comment.ts': '// showToolbar\n'
  });
  const initial = await executeFlight(repo, inputs, base, (cwd, exe, args) => {
    if (args[0] !== 'flight-killer') return execute(cwd, exe, args);
    write(flightFile, flightSource.replace(forCall, 'true'));
    return killerResult;
  });
  assert.deepEqual(initial.plan.paths, [flightFile, consumer]);
  const { context } = advanceFlight(repo, { step: 'diagnose', context: initial.context }, mkdtempSync(join(base, 'check-')), execute);
  const state = read(context);
  assert.equal(state.files[consumer], consumerSource);
  assert.ok(state.checks.some(c => c.name === '@example/other' && c.totals?.length));
  assert.deepEqual(state.paths, [flightFile]);
});

test('Flight rejects unrelated staging even in a real consumer with the wrapper call unchanged', async t => {
  const { repo, inputs, base, execute, write, calls } = flightFixture(t, '60539', false, { [consumer]: consumerSource });
  await assert.rejects(executeFlight(repo, inputs, base, (cwd, exe, args) => {
    if (args[0] !== 'flight-killer') return execute(cwd, exe, args);
    write(flightFile, flightSource.replace(forCall, 'true'));
    write(consumer, consumerSource + 'export const unrelated = true;\n');
    repo.git('add', flightFile, consumer);
    return killerResult;
  }), /unchanged Flight reference|outside Flight references/i);
  assert.ok(!calls.some(([cmd]) => cmd === 'restore'));
});

test('Flight limits the combined patch across repair rounds and at delivery', () => {
  const paths = Array.from({ length: 57 }, (_, i) => `editor/src/file${i}.ts`);
  const edits = Array.from({ length: 200 }, (_, i) => ({
    path: `editor/src/more${i}.ts`, before: 'old', after: 'new', reason: 'Update affected consumer'
  }));
  const repo = { dir: process.cwd(), git(cmd, name) {
    assert.equal(cmd, 'show');
    assert.equal(name, 'base:rush.json');
    return '{"projects":[{"projectFolder":"editor","packageName":"@example/editor"}]}';
  } };
  const plan = { workspace: { sha: 'base' }, scope: ['editor'], flight: { kind: 'FoR', id: '60539' }, targets: [{ path: paths[0] }] };
  const state = { plan, paths, scope: plan.scope, files: Object.fromEntries(edits.map(e => [e.path, 'old'])) };
  assert.throws(() => applyFlightEdits(repo, state, edits), /256 changed paths/);
  assert.throws(() => checkTargets(repo, state, paths.concat(edits.map(e => e.path))), /256 changed paths/);
});

test('Flight FoR executes once without package or PR flags and publishes only the validated draft', async t => {
  const { repo, inputs, base, execute, write, ado, calls } = flightFixture(t, '60539', true);
  let runs = 0;
  const result = await graduate(repo, inputs, base, (cwd, exe, args) => {
    if (args[0] !== 'flight-killer') return execute(cwd, exe, args);
    assert.equal(exe, 'rush');
    assert.deepEqual(args, ['flight-killer', '--id', '60539']);
    runs++;
    write(flightFile, flightSource.replace(forCall, 'true'));
    repo.git('add', flightFile);
    return killerResult;
  }, ado, undefined, flightFlow);
  assert.equal(runs, 1);
  assert.equal(result.validation_results.branch, 'user/demo/graduate-flight-run-1');
  assert.equal(repo.branch(), 'main');
  assert.match(result.pr_url, /pullrequest\/42$/);
  assert.equal(calls.filter(c => c[0] === 'POST').length, 1);
  assert.deepEqual(read(result.evidence).commands, ['rush build -t @msinternal/x-killer', 'rush flight-killer --id 60539']);
});

test('Flight FoR cannot unstage or deliver a partial result', async t => {
  const { repo, inputs, base, execute, write, calls } = flightFixture(t, '60539', false, {
    [flightFile]: flightSource + `export const duplicate = () => ${forCall};\n`
  });
  await assert.rejects(executeFlight(repo, inputs, base, (cwd, exe, args) => {
    if (args[0] !== 'flight-killer') return execute(cwd, exe, args);
    write(flightFile, flightSource + 'export const duplicate = () => true;\n');
    repo.git('add', flightFile);
    return killerResult;
  }), /60539 remains/);
  assert.equal(repo.git('diff', '--cached', '--name-only').trim(), flightFile);
  assert.ok(!calls.some(c => ['push', 'POST', 'restore'].includes(c[0])));
});

test('Flight blocks an Agent edit to a sibling control before it changes the checkout', async t => {
  const { repo, inputs, base, execute } = flightFixture(t, 'Demo Feature');
  const dir = () => mkdtempSync(join(base, 'job-'));
  const initial = await executeFlight(repo, inputs, dir(), execute);
  const { context } = advanceFlight(repo, { step: 'diagnose', context: initial.context }, dir(), execute);
  const { id } = read(context);
  const before = repo.git('diff');
  const reply = edits => advanceFlight(repo, { context, step: 'apply', response: response(base, { id, edits }) }, dir(), execute);
  assert.throws(() => reply([{ path: flightFile, before: forCall, after: 'true', reason: 'Other gate' }]), /Unapproved control/);
  assert.equal(repo.git('diff'), before);
  assert.throws(() => reply([{ path: registry, delete: true, reason: 'Stale' }]), /snapshot/);
  assert.equal(repo.git('diff'), before);
});

for (const template of ['killswitch-graduation', 'killswitch-graduation-inline', 'flight-graduation', 'flight-graduation-inline']) {
  test(`${template} connects preparation, execution and delivery with the right authorization`, () => {
    checkTemplate(template);
  });
}

function checkTemplate(template) {
  const flight = template.startsWith('flight-');
  const text = readFileSync(`example_workflows/${template}.json`, 'utf8');
  const graph = JSON.parse(text);
  const node = id => graph.nodes.find(n => n.id === id);
  const sourceOf = (id, input) => {
    const index = node(id).inputs.findIndex(i => i.name === input);
    assert.notEqual(index, -1, `Missing input ${id}.${input}`);
    const [link, from, slot, to, dest] = graph.links.find(l => l[0] === node(id).inputs[index].link);
    assert.deepEqual([to, dest], [id, index]);
    assert.ok(node(from).outputs[slot].links.includes(link));
    return [node(from).type, node(from).outputs[slot].name];
  };
  assert.deepEqual(sourceOf(flight ? 10 : 3, 'workspace'), ['McPrepareOdspWebDependencies', 'workspace']);
  assert.deepEqual(sourceOf(14, 'workspace'), ['McSyncOdspWeb', 'workspace']);
  assert.ok(Buffer.byteLength(text) <= 65536);
  for (const n of graph.nodes.filter(n => n.properties.aux_id)) {
    assert.equal(n.properties.aux_id, 'tonghaoch/mc-automation-nodes');
    assert.equal(n.properties.ver, flight ? 'v0.0.8' : 'v0.0.6');
    assert.deepEqual(sourceOf(n.id, 'codespace'), ['FactoryLoadCodespace', 'CODESPACE']);
  }
  const syncDefinition = JSON.parse(readFileSync('nodes/sync-odsp-web/node.json'));
  for (const name of ['allow_switch_to_main', 'stash_changes']) {
    assert.equal(syncDefinition.inputs[name].default, false);
    assert.equal(node(2).inputs.find(i => i.name === name).link, null);
  }
  assert.deepEqual(node(2).inputs.map(i => i.name), Object.keys(syncDefinition.inputs));
  assert.deepEqual(node(2).widgets_values, ['main', false, false]);
  assert.deepEqual(node(2).outputs.map(o => o.name), syncDefinition.outputs.map(o => o.name));
  if (flight) {
    assert.equal(node(10).type, 'McExecuteFlight');
    assert.equal(node(10).inputs.find(i => i.name === 'flight').type, 'STRING');
    assert.equal(node(10).widgets_values[0], '');
    assert.deepEqual(sourceOf(31, 'plan'), ['McExecuteFlight', 'plan']);
    assert.equal(node(31).type, 'McPublishFlightGraduation');
    assert.equal(node(17).type, 'McCheckFlightGraduation');
    assert.doesNotMatch(text, /McDetect|FactoryApproval|approved_targets|flight-analysis|ks-context\.json|after approval/i);
    assert.deepEqual(graph.nodes.filter(n => n.type === 'FactoryAgent').map(n => n.id), [18, 20, 22, 24, 26, 28]);
  }
  const inline = template.endsWith('-inline');
  const prefix = flight ? 'flight' : 'ks';
  const skills = [[15, `${prefix}-cleanup-and-repair`], [16, `${prefix}-review`]];
  if (!flight) skills.push([4, 'ks-analysis']);
  for (const [id, skill] of skills) {
    const text = readFileSync(`${skill}/SKILL.md`, 'utf8');
    assert.ok(text.startsWith(`---\nname: ${skill}\ndescription: `));
    assert.equal(node(id).type, inline ? 'FactoryLoadSkillText' : 'FactoryLoadSkill');
    assert.equal(node(id).widgets_values[0], inline ? text : `tonghaoch/mc-automation-nodes/${skill}`);
  }
  const upstream = (id, name) => graph.links.find(l => l[0] === node(id).inputs.find(i => i.name === name).link)[1];
  assert.equal(upstream(17, 'context'), 10);
  assert.equal(node(17).widgets_values[0], 'diagnose');
  for (const id of [18, 20, 22, 24, 26, 28]) {
    assert.equal(node(id).type, 'FactoryAgent');
    assert.equal(node(id).inputs.find(i => i.name === 'code').link, null);
    assert.equal(upstream(id, 'skills'), id % 4 === 2 ? 15 : 16);
    assert.equal(upstream(id, 'files'), id - 1);
    assert.equal(upstream(id + 1, 'context'), id - 1);
    assert.equal(upstream(id + 1, 'response'), id);
    assert.deepEqual(sourceOf(id + 1, 'response'), ['FactoryAgent', 'new_files']);
    assert.equal(node(id + 1).widgets_values[0], id % 4 === 2 ? 'apply' : 'review');
  }
  assert.equal(node(30).widgets_values[0], 'final');
  assert.equal(upstream(30, 'context'), 29);
  assert.equal(upstream(31, 'context'), 30);
  assert.equal(upstream(31, 'create_pr'), 7);
  assert.equal(upstream(10, 'create_pr'), 7);
  assert.equal(node(7).widgets_values[0], false);
  if (!flight) {
    assert.equal(upstream(5, 'skills'), 4);
    for (const input of ['approved_targets', 'candidates']) assert.equal(upstream(31, input), upstream(10, input));
    assert.deepEqual(sourceOf(10, 'approved_targets'), ['FactoryApproval', 'item']);
    assert.deepEqual(sourceOf(9, 'item'), sourceOf(10, 'candidates'));
    assert.deepEqual(sourceOf(10, 'create_pr'), sourceOf(8, 'values.a'));
    assert.equal(node(5).inputs.find(i => i.name === 'code').link, null);
    assert.deepEqual(sourceOf(5, 'codespace'), ['FactoryLoadCodespace', 'CODESPACE']);
  }
}
