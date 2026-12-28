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
import { identify } from '../nodes/flight-request/request.mjs';
import { requestFlight } from '../nodes/flight-request/main.mjs';
import { sourceFile } from '../nodes/graduate-flight/bindings.mjs';
import { analyze as analyzeFiles, flightPlan } from '../nodes/graduate-flight/scan.mjs';
import { editable } from '../nodes/graduate-flight/patch.mjs';
import { executeGraduation as executeFlight } from '../nodes/graduate-flight/main.mjs';
import { checkSource, checkTargets, wrapperFailures } from '../nodes/graduate-flight/policy.mjs';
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

const flightFlow = {
  executeGraduation: (repo, inputs, dir, _execute, ado) => executeFlight(repo, inputs, dir, ado),
  advance: advanceFlight, finish: finishFlight
};
const analyze = (ts, path, text, flight) => analyzeFiles(ts, new Map([[path, sourceFile(ts, path, text)]]), flight);
const flightFile = 'editor/src/Flights.ts';
const consumer = 'other/src/Consumer.ts';
const consumerSource = `import { showToolbar } from '@example/editor';\nexport const visible = showToolbar();\n`;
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
const forEdit = { path: flightFile, line: 3, before: forCall, after: 'true' };
const ecsEdits = [
  { path: flightFile, line: 4, before: ecsCall, after: 'true' },
  { path: flightFile, line: 5, before: 'active("Demo Feature")', after: 'true' }
];

function flightSources(code) {
  return { dir: process.cwd(), git(cmd, ...args) {
    if (cmd === 'grep') return [...code].filter(([, text]) => args.some((arg, i) => args[i - 1] === '-e' && text.includes(arg)))
      .map(([p]) => `base:${p}\0`).join('');
    assert.equal(cmd, 'show');
    if (args[0] === 'base:rush.json') return JSON.stringify({
      projects: ['editor', 'other'].map(projectFolder => ({ projectFolder, packageName: `@example/${projectFolder}` }))
    });
    return code.get(args[0].slice(5));
  } };
}

function flightFixture(t, flight, create_pr = false, files = {}) {
  const f = fixture(t, null, {
    [flightFile]: flightSource, [registry]: JSON.stringify(manifest),
    'odsp-common/ecs-flight/src/EcsClientExperiments.json': '{"MultiVariant":0}',
    'editor/src/Flights.test.ts': `test("fixture only", () => expect(active('NotInCode')).toBe(false));\n`,
    ...files
  });
  f.inputs = { workspace: f.inputs.candidates.workspace, flight, create_pr };
  f.calls.length = 0;
  f.job = (graduate_to, edits, sources = []) => {
    const { request } = requestFlight(f.repo, { ...f.inputs, graduate_to }, mkdtempSync(join(f.base, 'request-')));
    const file = response(mkdtempSync(join(f.base, 'reply-')), {
      id: request.id, sha: request.workspace.sha, direction: graduate_to, decision: 'graduate', sources, edits
    });
    return { request, create_pr, response: file };
  };
  return f;
}

test('Flight distinguishes registered keys from exact source candidates without guessing a manifest bit', () => {
  assert.deepEqual(identify(' 60539 ', manifest), { kind: 'FoR', id: '60539' });
  assert.deepEqual(identify('SourceOnly', manifest), { kind: 'ECS', id: 'SourceOnly', registered: false });
  assert.deepEqual(identify('client:Flag', manifest), { kind: 'ECS', id: 'client:Flag', registered: false });
  assert.deepEqual(identify('Demo Feature', manifest), { kind: 'ECS', id: 'Demo Feature', registered: true, index: 0 });
  for (const value of [null, 60539, '', ' ', '0', '060539', '60539,60540', '60539 60540', '--pr', 'https://example.com']) {
    assert.throws(() => identify(value, manifest), /one FoR|number|exact ECS/);
  }
  assert.throws(() => identify('broken', { broken: '3' }), /manifest/);
  assert.throws(() => identify('60539', { '60539': 0 }), /Ambiguous/);
});

test('Flight requires a direction and pins the Agent checkout and reply to that choice', t => {
  const { repo, inputs, base } = flightFixture(t, 'SourceOnly');
  for (const graduate_to of [undefined, 'Choose ON or OFF', 'true', false]) {
    assert.throws(() => requestFlight(repo, { ...inputs, graduate_to }, base), /ON or OFF/);
  }
  assert.throws(() => requestFlight(repo, { ...inputs, flight: 'MultiVariant', graduate_to: 'ON' }, base), /experiment/);
  const job = graduate_to => requestFlight(repo, { ...inputs, graduate_to }, mkdtempSync(join(base, 'request-')));
  const { code, files, request, summary } = job('OFF');
  assert.deepEqual(code, { repository: inputs.workspace.repository, sha: inputs.workspace.sha });
  assert.deepEqual(read(files), request);
  assert.match(summary, /OFF.*absent/);
  assert.notEqual(request.id, job('ON').request.id);
  assert.equal(repo.branch(), 'main');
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
  assert.ok(info(source.replace('enum Features', 'export enum Features'), '60539').exports.has('First'));
  for (const code of [
    source.replace('static first()', 'static first(gate)'),
    source.replace('@microsoft/sp-core-library', 'another-module'),
    source.replace('const key', 'let key'),
    source.replace('isEcsFlightEnabled(key)', 'isEcsFlightEnabled(key, mutate())'),
    source.replace('gate.isEcsFlightEnabled', 'gate?.isEcsFlightEnabled')
  ]) assert.throws(() => info(code), /unsupported/i);
});

test('Flight follows FoR and ECS through typed descriptors, aliases, page snapshots and local wrappers', () => {
  const ts = parser(process.cwd());
  const source = `import { _SPFlight as gate } from '@microsoft/sp-core-library';
import Overrides from '@msinternal/utilities-features/lib/FeatureOverrides';
import { Features, isSPFeatureEnabled, isSPEcsFeatureEnabled } from '@msinternal/utilities-features';
import { isFeatureEnabled as legacy, isEcsFeatureEnabled } from '@ms/app-cores-odsp/lib/utilities/features/isFeatureEnabled';
import { isEcsFlightEnabled } from '@msinternal/ecs-flight';
const ids = { page: 60539, other: 60540 } as const;
const odb: IFeature = { ODB: ids.page };
const name = 'SourceOnly';
const key: IEcsFeature = { ODBECS: name, Fallback: false };
const alias = key;
function page(id: number) { return gate.isEnabled(id); }
const entries = [
  page(ids.page), page(ids.other), Overrides.isFeatureEnabled(odb, context.ExpFeatures),
  Features.isFeatureEnabled(odb), legacy(odb), isSPFeatureEnabled(odb, flags),
  gate.isEcsFlightEnabled(name), isEcsFlightEnabled(name, flags), Overrides.isEcsFeatureEnabled(alias),
  isEcsFeatureEnabled({ ODBECS: name }), Features.isFeatureEnabled(key), isSPEcsFeatureEnabled(key, flags)
];`;
  const calls = value => analyze(ts, flightFile, source, identify(value, manifest)).targets.map(t => t.evidence);
  assert.deepEqual(calls('60539'), ['page(ids.page)', 'Overrides.isFeatureEnabled(odb, context.ExpFeatures)',
    'Features.isFeatureEnabled(odb)', 'legacy(odb)', 'isSPFeatureEnabled(odb, flags)']);
  assert.deepEqual(calls('SourceOnly'), ['gate.isEcsFlightEnabled(name)', 'isEcsFlightEnabled(name, flags)',
    'Overrides.isEcsFeatureEnabled(alias)', 'isEcsFeatureEnabled({ ODBECS: name })', 'Features.isFeatureEnabled(key)',
    'isSPEcsFeatureEnabled(key, flags)']);
});

test('Flight follows a pure descriptor forwarder but never treats a composite wrapper as the target', () => {
  const ts = parser(process.cwd());
  const flight = identify('60539', manifest);
  const code = `import { FeatureOverrides as checks } from '@msinternal/utilities-features';
function localCheck(id: number) { return checks.isFeatureEnabled({ ODB: id }); }
const use = () => localCheck(60539) && stillRequired();
`;
  assert.deepEqual(analyze(ts, flightFile, code, flight).targets.map(t => t.evidence), ['localCheck(60539)']);
  assert.throws(() => analyze(ts, flightFile, code.replace('return checks', 'return unrelated() && checks'), flight),
    /unsupported.*Flights\.ts:3/);
});

test('Flight edits only ODB in a mixed channel declaration and ignores other numeric domains', () => {
  const ts = parser(process.cwd());
  const flight = identify('60539', manifest);
  const code = `import { FeatureOverrides } from '@msinternal/utilities-features';
const channels = { ODB: 60539, ODC: 'Another', ECS: 900, OneDrive: true, Fallback: false };
const use = () => FeatureOverrides.isFeatureEnabled(channels);
const legacy = () => FeatureOverrides.isFeatureEnabled({ ECS: 60539 });
const debug = () => FeatureOverrides.isFeatureEnabled({ ODB: -60539 });
`;
  const sites = analyze(ts, flightFile, code, flight).targets;
  assert.deepEqual(sites.map(s => [s.mode, s.line, s.evidence]), [['field', 2, '60539']]);
  assert.equal(sites[0].name, null, 'A channel field is not an exported helper to look up across the repo');
  const selected = code.replace('ODB: 60539', 'ODB: false');
  const plan = { flight, direction: 'OFF', targets: sites };
  for (const wrong of [selected.replace('ODB: false', 'ODB: true'), selected.replace("ODC: 'Another'", 'ODC: true')]) {
    assert.throws(() => checkSource({ dir: process.cwd() }, plan, flightFile,
      selected.split('\n')[1], wrong.split('\n')[1]), /control change/);
  }
});

test('Flight stops on mixed providers, lookalike imports and mutable or effectful arguments', () => {
  const ts = parser(process.cwd());
  const flight = identify('Key', manifest);
  for (const code of [
    `import { isEcsFeatureEnabled as on } from 'unrelated/utilities/features/isFeatureEnabled';
     on({ ODBECS: 'Key' });`,
    `import { FeatureOverrides } from '@msinternal/utilities-features';
     const feature = { ODBECS: 'Key' }; feature.ODBECS = 'Another'; FeatureOverrides.isEcsFeatureEnabled(feature);`,
    `import { isEcsFlightEnabled } from '@msinternal/ecs-flight'; isEcsFlightEnabled('Key', sideEffect());`,
    `import { getEcsExperimentVariant } from '@msinternal/ecs-flight'; getEcsExperimentVariant('Key');`
  ]) assert.throws(() => analyze(ts, flightFile, code, flight), /unsupported|ambiguous|mutat/i);
  const video = 'odsp-next/apps/video-hub/src/app/Sample.tsx';
  const mixed = `import { useEcsBooleanSetting } from '../hooks/useEcsBooleanSetting';
import { isEcsFlightEnabled } from '@msinternal/ecs-flight';
const a = useEcsBooleanSetting('Key'); const b = isEcsFlightEnabled('Key');`;
  assert.throws(() => analyze(ts, video, mixed, flight), /across providers/);
});

test('Flight handles service-worker snapshots, classic reads, feature switchers and ECS bitset readers by source', () => {
  const ts = parser(process.cwd());
  const sw = 'odsp-common/odsp-serviceworker/sp-serviceworker/src/Reader.ts';
  const player = 'stream/components/OnePlayerMsOdspPlaybackSources/src/bootstrapping/';
  const cases = [
    [sw, `import Handler from './SPPageHandler'; class Page extends Handler { get f() { return this.isFlightEnabled(60539); } }`,
      '60539', 'this.isFlightEnabled(60539)'],
    [sw, `import SPConfig from './SPConfig'; SPConfig.current.isEcsFlightEnabled('Demo Feature', flags);`,
      'Demo Feature', `SPConfig.current.isEcsFlightEnabled('Demo Feature', flags)`],
    ['odsp-common/jsgrid/src/legacy/init.ts', 'Flighting.VariantConfiguration.IsExpFeatureClientEnabled(60539);',
      '60539', 'Flighting.VariantConfiguration.IsExpFeatureClientEnabled(60539)'],
    [flightFile, `import * as fs from '@msinternal/feature-switcher'; fs.isEnabled({ ODB: 60539 }, ctx, { killSwitch: other });`,
      '60539', '60539'],
    [flightFile, `import * as sp from '@microsoft/sp-core-library'; sp._SPFlight.isEnabled(60539);`,
      '60539', 'sp._SPFlight.isEnabled(60539)'],
    [player + 'media.ts', `const config = {name:'Demo Feature', index:0}; isEcsClientFlightEnabled(config, page);`,
      'Demo Feature', 'isEcsClientFlightEnabled(config, page)']
  ];
  for (const [path, code, id, site] of cases) {
    assert.deepEqual(analyze(ts, path, code, identify(id, manifest)).targets.map(t => t.evidence), [site], code);
  }
  const [path, code, id] = cases.at(-1);
  assert.throws(() => analyze(ts, path, code.replace('index:0', 'index:1'), identify(id, manifest)), /index/);
});

test('Flight verifies an exported descriptor through package exports, and follows table members rather than a shared name', () => {
  const ts = parser(process.cwd());
  const files = new Map(Object.entries({
    'editor/src/index.ts': `export { ids } from './Gate';`,
    'editor/src/Gate.ts': `export const ids = { small: 60539, unrelated: 605390 } as const;`,
    'other/src/Use.ts': `import { ids as keys } from '@example/editor';
import { _SPFlight } from '@microsoft/sp-core-library';
export const f = () => _SPFlight.isEnabled(keys.small) && _SPFlight.isEnabled(keys.unrelated);`
  }).map(([p, code]) => [p, sourceFile(ts, p, code)]));
  const result = analyzeFiles(ts, files, identify('60539', manifest), p => {
    const projectFolder = p.split('/')[0];
    return { projectFolder, packageName: `@example/${projectFolder}` };
  });
  assert.deepEqual(result.targets.map(t => t.evidence), ['_SPFlight.isEnabled(keys.small)']);
  assert.ok(result.exports.has('small'));
});

test('Flight binds element and destructured reads to the same table entry, never a mutable lookup', () => {
  const ts = parser(process.cwd());
  const code = `import { _SPFlight as gate } from '@microsoft/sp-core-library';
const ids = { target: 60539, other: 60540 } as const;
const {target: local} = ids;
const result = gate.isEnabled(ids.target) && gate.isEnabled(ids['target']) && gate.isEnabled(local);
`;
  const check = text => analyze(ts, flightFile, text, identify('60539', manifest)).targets;
  assert.deepEqual(check(code).map(t => t.evidence), ['gate.isEnabled(ids.target)', "gate.isEnabled(ids['target'])", 'gate.isEnabled(local)']);
  for (const extra of [`ids['target'] = 60540;`, `ids[which] = 60540;`, `gate.isEnabled(ids[which]);`]) {
    assert.throws(() => check(code + extra), /unsupported|ambiguous/i);
  }
});

test('Flight refuses a reassigned forwarder, a conflicting service-worker method, or a snapshot getter', () => {
  const ts = parser(process.cwd());
  const flight = identify('60539', manifest);
  const sw = 'odsp-common/odsp-serviceworker/sp-serviceworker/src/Reader.ts';
  for (const code of [
    `import { _SPFlight as gate } from '@microsoft/sp-core-library';
     let read = id => gate.isEnabled(id); read = id => !gate.isEnabled(id); read(60539);`,
    `class Reader { isFlightEnabled(id) { return !this.read(id); } get active() { return this.isFlightEnabled(60539); } }`,
    `import { FeatureOverrides } from '@msinternal/utilities-features';
     const ctx = { get exp() { mark(); return []; } }; FeatureOverrides.isFeatureEnabled({ODB:60539}, ctx.exp);`
  ]) assert.throws(() => analyze(ts, sw, code, flight), /ambiguous|unsupported/i, code);
});

test('Flight selects a single operand of a paired rollout without forcing its sibling or experiment', () => {
  const ts = parser(process.cwd());
  const paired = `import { _SPFlight as gate } from '@microsoft/sp-core-library';
import { isEAPFeatureEnabled } from '@msinternal/sp-vinci-data-provider';
const enabled = isEAPFeatureEnabled(60539, 60540, eligible);`;
  const player = 'stream/components/OnePlayerMsOdspPlaybackSources/src/bootstrapping/context.ts';
  const experiment = `import { isFeatureOrExperimentEnabled, isExperimentEnabledOrOverridden as treatment } from './features';
const enabled = isFeatureOrExperimentEnabled(60539, 90210, context);`;
  const replacement = (code, id, direction, path = flightFile) =>
    analyzeFiles(ts, new Map([[path, sourceFile(ts, path, code)]]), identify(id, manifest), undefined, direction).targets[0].after;
  assert.equal(replacement(paired, '60539', 'ON'), 'true');
  assert.equal(replacement(paired, '60539', 'OFF'), '(gate.isEnabled(60540) && eligible)');
  assert.equal(replacement(paired, '60540', 'ON'), '(gate.isEnabled(60539) || eligible)');
  assert.equal(replacement(paired, '60540', 'OFF'), 'gate.isEnabled(60539)');
  assert.equal(replacement(experiment, '60539', 'OFF', player), '(treatment(90210, context) > 0)');
  assert.equal(replacement(experiment, '60539', 'ON', player), '(treatment(90210, context) > 0 || true)');
  assert.throws(() => replacement(paired.replace('eligible', 'checkEligibility()'), '60540', 'OFF'), /unsupported/i);
  assert.throws(() => replacement(experiment, '90210', 'ON', player), /unsupported/i);
});

test('Flight will not discard an active sibling rule in a search predicate factory', () => {
  const ts = parser(process.cwd());
  const path = 'sp-client/libraries/sp-search-common/src/flights.ts';
  const source = `import { _SPFlight } from '@microsoft/sp-core-library';
const protectedId = 60539;
function makeFlightCheck(id) {
  return () => {
    if (id === protectedId && !rollback()) return true;
    return _SPFlight.isEnabled(id);
  };
}
export const guarded = makeFlightCheck(protectedId);
export const other = makeFlightCheck(60540);`;
  assert.throws(() => analyze(ts, path, source, identify('60539', manifest)), /unsupported/i);
  assert.equal(analyze(ts, path, source, identify('60540', manifest)).targets[0].mode, 'factory');
});

test('Flight protects per-file local polarity and sibling calls through forwarding functions in repair', () => {
  const ts = parser(process.cwd());
  const flight = identify('60539', manifest);
  const before = `import { _SPFlight as gate } from '@microsoft/sp-core-library';
function read(n) { return gate.isEnabled(n); }
function run() { const enabled = read(60539); return enabled && read(60540) && isNeighborFlightEnabled(); }`;
  const sources = new Map([['editor/src/First.ts', 'function run() { const a = true; }'], [flightFile, before]]
    .map(([p, text]) => [p, sourceFile(ts, p, text)]));
  const plan = { direction: 'ON', flight, targets: analyzeFiles(ts, sources, flight).targets };
  const selected = before.replace('read(60539)', 'true');
  for (const [old, next] of [['= true', '= false'], ['read(60540)', '!read(60540)'], ['isNeighborFlightEnabled()', '!isNeighborFlightEnabled()']]) {
    assert.throws(() => checkSource({ dir: process.cwd() }, plan, flightFile, selected, selected.replace(old, next)),
      /ON behavior|control change/, next);
  }
});

test('Flight permits retiring a gate mock and obsolete branch case without exempting sibling controls in tests', () => {
  const flight = identify('63298', manifest);
  const gate = `import { FeatureOverrides } from '@msinternal/utilities-features';
export function checkStorage() { return FeatureOverrides.isFeatureEnabled({ ODB: 63298 }); }`;
  const testPath = 'editor/src/StorageReadiness.test.ts';
  const subject = 'editor/src/StorageReadiness.ts';
  const readiness = `import { checkStorage } from './Flights';
export const isStorageEnabledForLibrary = (ctx, url) => checkStorage() && checkReadiness(ctx, url);`;
  const setup = `import { isStorageEnabledForLibrary } from './StorageReadiness';
import { _SPFlight } from '@microsoft/sp-core-library';
const mockIsEnabled = jest.fn();
jest.mock('./Flights', () => ({ checkStorage: () => mockIsEnabled() }));
`;
  const dropped = `it('skips the check while off', () => {
  mockIsEnabled.mockReturnValue(false);
  expect(isStorageEnabledForLibrary(ctx, url)).toBe(false);
});\n`;
  const kept = `it('checks readiness', () => {
  expect(isStorageEnabledForLibrary(ctx, url)).toBe(true);
  expect(_SPFlight.isEnabled(60539)).toBe(false);
  expect(isNeighborFlightEnabled()).toBe(true);
});\n`;
  const old = setup + dropped + kept;
  const next = setup.slice(0, setup.indexOf('const mock')) + kept;
  const repo = flightSources(new Map([[flightFile, gate], [subject, readiness], [testPath, old]]));
  const plan = flightPlan(repo, { workspace: { sha: 'base' }, flight, direction: 'ON' },
    { edits: [{ path: flightFile, line: 2, before: 'FeatureOverrides.isFeatureEnabled({ ODB: 63298 })', after: 'true' }] }, editable);
  checkSource(repo, plan, testPath, old, next);
  const changes = new Map([[flightFile, null], [subject, 'export const isStorageEnabledForLibrary = checkReadiness;'], [testPath, next]]);
  assert.deepEqual(wrapperFailures(repo, plan, changes), []);
  changes.set(testPath, `const mockIsEnabled = jest.fn();\n${dropped}${next}`);
  assert.ok(wrapperFailures(repo, plan, changes).some(f => f.diagnostic.includes('mockIsEnabled')));
  const provider = old.replace('./Flights', '@msinternal/utilities-features')
    .replace('checkStorage: () => mockIsEnabled()', 'FeatureOverrides: { isFeatureEnabled: () => mockIsEnabled() }');
  checkSource(repo, plan, testPath, provider, next);
  for (const other of [old.replace('./Flights', './Unrelated'), provider.replace('@msinternal/utilities-features', './Unrelated')]) {
    assert.throws(() => checkSource(repo, plan, testPath, other, next), /Unapproved control/);
  }
  for (const wrong of [next.replace('60539', '60540'), next.replace('isNeighborFlightEnabled()', '!isNeighborFlightEnabled()'),
    next.replace('isStorageEnabledForLibrary(ctx, url)', 'true')]) {
    assert.throws(() => checkSource(repo, plan, testPath, old, wrong), /Unapproved control/);
  }
  assert.throws(() => checkSource(repo, plan, testPath, old.replace('checkStorage:', 'differentGate:'), next), /Unapproved control/);
  assert.throws(() => checkSource(repo, plan, 'editor/src/Actual.ts', old, next), /Unapproved control/);
});

test('Flight keeps a test double also used by an independent switch', () => {
  const spec = 'editor/src/Toolbar.test.ts';
  const mock = `const mockEnabled = vi.fn();
vi.mock('./Flights', () => ({ showToolbar: () => mockEnabled(), differentGate: () => mockEnabled() }));`;
  const repo = flightSources(new Map([[flightFile, flightSource], [spec, mock]]));
  const plan = flightPlan(repo, { workspace: { sha: 'base' }, direction: 'ON', flight: identify('60539', manifest) },
    { edits: [forEdit] }, editable);
  const keep = mock.replace('showToolbar: () => mockEnabled(), ', '');
  checkSource(repo, plan, spec, mock, keep);
  assert.deepEqual(wrapperFailures(repo, plan, new Map([[flightFile, null], [spec, keep]])), []);
  assert.throws(() => checkSource(repo, plan, spec, mock, ''), /Unapproved control/);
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
  const approved = { flight, direction: 'ON', targets: analyze(ts, flightFile, source, flight).targets };
  const enabled = source.replace(`return ${forCall};`, 'return true;').replace(`!${forCall}`, 'false').replace(`${forCall} && `, '');
  checkSource(repo, approved, flightFile, source.replaceAll(forCall, 'true'), enabled);
  for (const wrong of [enabled.replace('return true;', 'return false;'), enabled.replace('=> false;', '=> true;')]) {
    assert.throws(() => checkSource(repo, approved, flightFile, enabled, wrong), /ON behavior/);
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
  const approved = { flight, direction: 'ON', targets: analyze(parser(repo.dir), flightFile, source, flight).targets };
  const enabled = source.replaceAll("active('Demo Feature')", 'true');
  checkSource(repo, approved, flightFile, enabled, enabled);
  for (const wrong of [enabled.replace('= true', '= false'), enabled.replace('!true', 'true')]) {
    assert.throws(() => checkSource(repo, approved, flightFile, enabled, wrong), /ON behavior/);
  }
});

test('Flight refuses rather than partially graduating a key also passed indirectly', () => {
  const ts = parser(process.cwd());
  const flight = identify('Demo Feature', manifest);
  for (const indirect of [
    `_SPFlight['isEcsFlightEnabled']('Demo Feature');`,
    `const flag = _SPFlight.isEcsFlightEnabled; flag('Demo Feature');`,
    `const name = 'Demo Feature'; active(name); active(name ?? 'other');`
  ]) assert.throws(() => analyze(ts, flightFile, flightSource + indirect, flight), /unsupported|ambiguous/i, indirect);
});

test('Flight does not drop an unresolved indexed or data-driven use from a valid key proposal', () => {
  const flight = identify('Key', manifest);
  const before = `_SPFlight.isEcsFlightEnabled('Key')`;
  const code = `import { _SPFlight } from '@microsoft/sp-core-library'; ${before};`;
  for (const indirect of [
    `const legacy = { ECS: ActiveEcsClientFlights.EcsClientFlightInfo.Key };`,
    `const config = { switchType: 'ecsFlight', id: 'Key' };`,
    `const resolver = { name: 'Key', index: 0 };`
  ]) {
    const repo = { dir: process.cwd(), git(cmd, arg) {
      if (cmd === 'grep') return `base:${flightFile}\0`;
      if (arg === 'base:rush.json') return '{"projects":[{"projectFolder":"editor","packageName":"@example/editor"}]}';
      return code + indirect;
    } };
    assert.throws(() => flightPlan(repo, { workspace: { sha: 'base' }, direction: 'OFF', flight },
      { edits: [{ path: flightFile, line: 1, before, after: 'false' }] }, editable), /unsupported|unresolved/i);
  }
});

test('Flight search discards fixtures before enforcing its file budget and never takes a partial result', () => {
  let hits = Array.from({ length: 280 }, (_, i) => `editor/src/__tests__/file${i}.ts`);
  const repo = { dir: process.cwd(), git(cmd, arg, ...args) {
    if (cmd === 'grep') return (args.includes('60539') ? [flightFile, ...hits] : [flightFile]).map(p => `base:${p}\0`).join('');
    assert.equal(cmd, 'show');
    if (arg === 'base:rush.json') return '{"projects":[{"projectFolder":"editor","packageName":"@example/editor"}]}';
    assert.equal(arg, `base:${flightFile}`);
    return flightSource;
  } };
  const plan = () => flightPlan(repo, { workspace: { sha: 'base' }, direction: 'ON', flight: identify('60539', manifest) },
    { edits: [forEdit] }, editable);
  assert.deepEqual(plan().paths, [flightFile]);
  hits = hits.map(p => p.replace('__tests__/', ''));
  assert.throws(plan, /Too many Flight search matches/);
});

test('Flight follows inverted wrapper chains, but keeps unrelated business helpers and calls out stale literal guards', () => {
  const relay = 'editor/src/Relay.ts';
  const path = 'editor/src/App.ts';
  const code = new Map([
    [flightFile, flightSource],
    [relay, `import { showToolbar as first } from './Flights';\nexport const hideToolbar = () => !first();`],
    [path, `import { hideToolbar } from './Relay';
export function use() { return hideToolbar() ? old() : modern(); }
export function render() { if (!hideToolbar()) { return modern(); } return old(); }
export const choose = () => { if (hideToolbar()) return old(); else return modern(); };`]
  ]);
  const repo = flightSources(code);
  const plan = flightPlan(repo, { workspace: { sha: 'base' }, direction: 'ON', flight: identify('60539', manifest) },
    { edits: [forEdit] }, editable);
  assert.ok(plan.paths.includes(path));
  const changes = new Map([[flightFile, null], [relay, 'export const hideToolbar = () => false;'], [path, code.get(path)]]);
  assert.equal(wrapperFailures(repo, plan, changes).length, 2);
  changes.set(relay, null);
  for (const expression of ['false ? old() : modern()', '!true ? old() : modern()', 'true && modern()']) {
    changes.set(path, `export function use() { return ${expression}; }`);
    assert.equal(wrapperFailures(repo, plan, changes).length, 1);
  }
  for (const body of ['function use() { return old(); }', 'function render() { return old(); }', 'const choose = () => old();']) {
    changes.set(path, `export ${body}`);
    assert.equal(wrapperFailures(repo, plan, changes).length, 1, `Do not select the opposite arm: ${body}`);
  }
  changes.set(relay, 'export const renamed = () => false;');
  changes.set(path, `import { renamed } from './Relay';\nexport function use() { return renamed() ? old() : modern(); }`);
  assert.ok(wrapperFailures(repo, plan, changes).some(f => f.diagnostic.includes(relay)));
  changes.set(relay, null);
  changes.set(path, `// hideToolbar was retired\nexport function use() { return modern(); }
export function render() { return modern(); }\nexport const choose = () => modern();`);
  assert.deepEqual(wrapperFailures(repo, plan, changes), []);
});

test('Flight checks consumer selection without confusing an import alias with a sibling method or a property', () => {
  const view = 'editor/src/View.ts';
  const spec = 'editor/src/View.test.ts';
  const barrel = 'editor/src/index.ts';
  const call = 'isEnabled()';
  const src = `import { visible as isEnabled } from './index';\nimport { _SPFlight } from '@microsoft/sp-core-library';\n` +
    `export const shown = ${call};\nexport const options = { isEnabled: true };\nexport const other = _SPFlight.isEnabled(60540);\n`;
  const mock = `const mockIsEnabled = jest.fn();\njest.mock('./index', () => ({ visible: () => mockIsEnabled() }));\n`;
  const code = new Map([[flightFile, flightSource], [view, src], [spec, mock],
    [barrel, `export { showToolbar as visible } from './Flights';\n`]]);
  const repo = flightSources(code);
  const plan = flightPlan(repo, { workspace: { sha: 'base' }, direction: 'ON', flight: identify('60539', manifest) },
    { edits: [forEdit] }, editable);
  assert.ok(plan.paths.includes(spec));
  const good = src.slice(src.indexOf('import { _SPFlight')).replace(call, 'true');
  const changes = new Map([[flightFile, null], [barrel, null], [view, good], [spec, null]]);
  checkSource(repo, plan, spec, mock, '');
  checkSource(repo, plan, view, src, good);
  assert.deepEqual(wrapperFailures(repo, plan, changes), []);
  assert.throws(() => checkSource(repo, plan, view, src, good.replace('_SPFlight.isEnabled(60540)', 'false')), /control change/);
  changes.set(view, good.replace('shown = true', 'shown = false'));
  assert.ok(wrapperFailures(repo, plan, changes).some(f => f.diagnostic.includes(view)));
});

test('Flight follows the actual package export, not a same-named helper in another module', () => {
  const barrel = 'editor/src/index.ts';
  const spec = 'other/src/Consumer.test.ts';
  const code = new Map([[flightFile, flightSource], [consumer, consumerSource],
    [spec, `jest.mock('@example/editor', () => ({ showToolbar: jest.fn() }));`],
    ['editor/src/Other.ts', 'export function showToolbar() { return isNeighborEnabled(); }']]);
  const plan = () => flightPlan(flightSources(code), { workspace: { sha: 'base' }, direction: 'ON', flight: identify('60539', manifest) },
    { edits: [forEdit] }, editable);
  code.set(barrel, `export { showToolbar } from './Other';`);
  assert.deepEqual(plan().paths, [flightFile]);
  code.set(barrel, `export { showToolbar } from './Flights';`);
  assert.deepEqual(plan().paths, [flightFile, barrel, consumer, spec].sort());
});

test('Flight retires pure class fields and object methods, not multi-step methods or independent gates', () => {
  const ts = parser(process.cwd());
  const source = `import { _SPFlight } from '@microsoft/sp-core-library';
class Group { static check = () => ${forCall}; method() { observe(); return ${forCall}; } }
const helpers = { read: () => ${forCall}, allowed: () => ${forCall} && other() };`;
  assert.deepEqual(analyze(ts, flightFile, source, identify('60539', manifest)).targets.filter(t => t.retire).map(t => t.name),
    ['check', 'read']);
});

test('Flight recognizes wrapped function expressions and stops on untraceable default aliases', () => {
  const gate = `import { _SPFlight } from '@microsoft/sp-core-library';\n`;
  const plan = source => flightPlan(flightSources(new Map([[flightFile, gate + source]])),
    { workspace: { sha: 'base' }, direction: 'ON', flight: identify('60539', manifest) },
    { edits: [{ ...forEdit, line: 2 }] }, editable);
  for (const code of [
    `export default () => ${forCall};`,
    `export default function gate() { return ${forCall}; }`,
    `const gate = () => ${forCall}; export default gate;`,
    `const gate = () => ${forCall}; export { gate as default };`
  ]) assert.throws(() => plan(code), /default.*Flight|Flight.*default/i);
  const result = plan(`export const gate = (function () { return ${forCall}; });`);
  assert.ok(result.retirements.some(ref => ref.names.includes('gate')));
});

test('Flight stops before branching on an incomplete search, stale reply, changed choice or unrelated edit', async t => {
  const { repo, job, base, calls } = flightFixture(t, '60539');
  const inputs = job('ON', [forEdit]);
  const data = read(inputs.response[0]);
  const attempt = changes => executeFlight(repo, { ...inputs, response: response(base, { ...data, ...changes }) }, base);
  await assert.rejects(attempt({ decision: 'blocked', reason: 'Unresolved dynamic caller' }), /No edits applied/);
  for (const changed of [{ id: 'another' }, { direction: 'OFF' }, { sha: 'a'.repeat(40) }]) {
    await assert.rejects(attempt(changed), /Stale Flight/);
  }
  await assert.rejects(attempt({ edits: [{ ...forEdit, line: 1 }] }), /stale Flight edit/);
  await assert.rejects(attempt({ edits: [forEdit, { ...forEdit, path: '../outside' }] }), /editable/);
  await assert.rejects(attempt({ edits: [forEdit, { ...forEdit, path: 'other/Unrelated.ts' }] }), /Unexpected Flight edit/);
  await assert.rejects(executeFlight(repo, { ...inputs, create_pr: true }, base), /Draft choice/);
  await assert.rejects(executeFlight(repo, { ...inputs, request: { ...inputs.request, direction: 'OFF' } }, base), /request/);
  assert.equal(repo.branch(), 'main');
  assert.equal(repo.isDirty(), false);
  assert.ok(!calls.some(c => ['switch', 'POST', 'push', 'apply'].includes(c[0])));
});

test('Flight ECS replaces only matching calls, rechecks repairs and leaves the manifest and Draft alone', async t => {
  const { repo, job, base, execute, calls } = flightFixture(t, 'Demo Feature', false, {
    'editor/src/__mocks__/Gate.ts': flightSource.replaceAll('Demo Feature', 'NotInCode'),
    'editor/src/__fixtures__/Gate.ts': flightSource.replaceAll('Demo Feature', 'NotInCode')
  });
  const inputs = job('ON', ecsEdits);
  await assert.rejects(executeFlight(repo, { ...inputs, create_pr: 'true' }, base), /Draft/);
  const other = structuredClone(inputs);
  other.request.workspace.sha = 'a'.repeat(40);
  await assert.rejects(executeFlight(repo, other, base), /SHA/);
  assert.equal(repo.branch(), 'main');
  const result = await graduate(repo, inputs, base, execute, null, (state, step, round) => {
    if (step !== 'apply' || round !== 1) return {};
    assert.deepEqual(state.plan.flight, { kind: 'ECS', id: 'Demo Feature', registered: true, index: 0 });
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

test('Flight applies the requested OFF behavior for 63298 only after a complete local Agent proposal', async t => {
  const second = 'editor/src/Create.ts';
  const f = flightFixture(t, '63298', false, { [flightFile]: odbSource,
    [second]: odbSource.replace('isWikiEnabled', 'readGate') + 'export const create = () => !readGate() ? old() : modern();\n' });
  const { repo, base, calls, execute } = f;
  const proposal = [flightFile, second].map(path => ({ path, line: 2, before: 'FeatureOverrides.isFeatureEnabled({ ODB: 63298 })', after: 'false' }));
  await assert.rejects(executeFlight(repo, f.job('OFF', proposal.slice(0, 1)), base), /Missing.*Create\.ts:2/);
  await assert.rejects(executeFlight(repo, f.job('ON', proposal), base), /Wrong ON/);
  assert.equal(repo.branch(), 'main');
  assert.equal(repo.isDirty(), false);
  const result = await graduate(repo, f.job('OFF', proposal), base, execute, null, (state, step, round) => {
    if (step !== 'apply' || round !== 1) return {};
    assert.equal(repo.isDirty(), false);
    assert.equal(state.plan.targets.length, 2);
    return { edits: [
      { path: flightFile, delete: true, reason: 'Only the retired gate remained' },
      { path: second, before: state.files[second], after: 'export const create = () => old();\n', reason: 'Negative condition is true for OFF' }
    ] };
  }, flightFlow);
  assert.equal(result.validation_results.graduate_to, 'OFF');
  assert.equal(existsSync(join(repo.dir, flightFile)), false);
  assert.equal(readFileSync(join(repo.dir, second), 'utf8'), 'export const create = () => old();\n');
  assert.equal(repo.git('diff', '--cached', 'HEAD'), '');
  assert.ok(!calls.some(c => ['push', 'POST', 'commit', 'restore'].includes(c[0]) || c.includes('flight-killer')));
});

test('Flight never infers ECS ownership from the registry alone, substrings, case, comments or tests', async t => {
  const { repo, job, inputs, base, calls } = flightFixture(t, 'NotInCode', false, {
    'editor/src/Comment.ts': '// NotInCode\n',
    'editor/src/__fixtures__/Gate.ts': flightSource.replaceAll('Demo Feature', 'NotInCode')
  });
  for (const name of ['NotInCode', 'Demo', 'demo feature']) {
    inputs.flight = name;
    await assert.rejects(executeFlight(repo, job('ON', ecsEdits), base), /No confirmed boolean ECS/);
  }
  assert.equal(repo.git('diff', 'HEAD'), '');
  assert.ok(calls.some(([cmd]) => cmd === 'grep'));
  assert.ok(!calls.some(([cmd]) => ['apply', 'switch', 'push', 'POST', 'commit', 'restore'].includes(cmd)));
});

test('Flight binds the reviewed behavior for 63298 to delivery and keeps the Draft choice independent', async t => {
  const { repo, job, base, calls, execute, ado } = flightFixture(t, '63298', false, { [flightFile]: odbSource });
  const inputs = job('ON', [{ path: flightFile, line: 2, before: 'FeatureOverrides.isFeatureEnabled({ ODB: 63298 })', after: 'true' }]);
  const result = await verified(repo, inputs, base, execute, ado, (state, step, round) =>
    step === 'apply' && round === 1 ? { edits: [{ path: flightFile, delete: true, reason: 'Retire the gate module' }] } : {}, flightFlow);
  const { plan } = result;
  assert.equal(plan.flight.id, '63298');
  assert.equal(plan.targets[0].path, flightFile);
  await assert.rejects(finishFlight(repo, { ...result, create_pr: true }, base, ado), /publication choice/i);
  const changed = structuredClone(plan);
  changed.flight.id = '12345';
  await assert.rejects(finishFlight(repo, { ...result, plan: changed, create_pr: false }, base, ado), /changed/i);
  await assert.rejects(finishFlight(repo, { ...result, plan: { ...plan, direction: 'OFF' }, create_pr: false }, base, ado), /changed/i);
  const delivery = await finishFlight(repo, { ...result, create_pr: false }, base, ado);
  assert.equal(delivery.pr_url, '');
  assert.deepEqual(read(delivery.evidence).plan, plan);
  assert.ok(!calls.some(([cmd]) => ['GET', 'POST', 'push', 'commit'].includes(cmd)));
});

test('Flight follows an unregistered ECS key through a re-export, keeps independent controls and reports the gap', async t => {
  const name = 'Unlisted';
  const definition = 'editor/src/Definition.ts';
  const lookup = 'enabled(rollout)';
  const app = `import { optIn as rollout } from './Alias';
import { isEcsFeatureEnabled as enabled } from '@ms/app-cores-odsp/lib/utilities/features/isFeatureEnabled';
export const visible = () => (${lookup} || treatment) && !stop();
`;
  const { repo, base, job, execute } = flightFixture(t, name, false, {
    'editor/src/Key.ts': `export const SEARCH_KEY = '${name}';\n`,
    [definition]: `import { SEARCH_KEY } from './Key';\nexport const chosen: IEcsFeature = { ODBECS: SEARCH_KEY };\n`,
    'editor/src/Alias.ts': `export { chosen as optIn } from './Definition';\n`,
    [flightFile]: app
  });
  const inputs = job('OFF', [{ path: flightFile, line: 3, before: lookup, after: 'false' }]);
  const result = await graduate(repo, inputs, base, execute, null, (state, step, round) => {
    if (step !== 'apply' || round !== 1) return {};
    assert.equal(state.files[flightFile], app.replace(lookup, 'false'));
    assert.ok(state.plan.paths.includes(definition));
    assert.ok(state.plan.paths.includes('editor/src/Alias.ts'));
    assert.ok(state.failures.some(f => f.diagnostic.includes('editor/src/Key.ts')), 'The old ECS key must not be delivered');
    return { edits: [
      { path: flightFile, before: state.files[flightFile], after: 'export const visible = () => treatment && !stop();\n', reason: 'Retain the experiment' },
      { path: 'editor/src/Alias.ts', delete: true, reason: 'No remaining imports' },
      { path: 'editor/src/Key.ts', delete: true, reason: 'The key is now unused' },
      { path: definition, delete: true, reason: 'Only this control was defined here' }
    ] };
  }, flightFlow);
  assert.equal(result.validation_results.graduate_to, 'OFF');
  assert.equal(result.validation_results.flight.registered, false);
  assert.match(result.summary, /Unlisted.*OFF.*absent/);
  assert.match(readFileSync(join(repo.dir, flightFile), 'utf8'), /treatment && !stop\(\)/);
  assert.equal(existsSync(join(repo.dir, definition)), false);
  assert.equal(readFileSync(join(repo.dir, registry), 'utf8'), JSON.stringify(manifest));
});

test('Flight keeps stubs off disk and requires the helper, barrel, aliased callers and mock to be removed together', async t => {
  const barrel = 'editor/src/index.ts';
  const spec = 'editor/src/Toolbar.test.ts';
  const render = `import { visible as gate } from '@example/editor';\nexport const render = () => gate() ? modern() : old();\n`;
  const setup = `const mockIsEnabled = jest.fn();\njest.mock('./Flights', () => ({ showToolbar: () => mockIsEnabled() }));\n`;
  const { repo, job, base, execute, calls } = flightFixture(t, '60539', false, {
    [barrel]: `export { showToolbar as visible } from './Flights';\nexport const other = 1;\n`,
    [consumer]: render,
    [spec]: `${setup}it('shows the toolbar', () => expect(render()).toBe('toolbar'));\n`,
    'other/package.json': JSON.stringify({ name: '@example/other', scripts: { '_phase:test': 'unit' } }),
    'other/src/Unrelated.ts': `export function showToolbar() { return anotherGate(); }\n`,
    'other/src/Comment.ts': '// showToolbar\n'
  });
  const result = await graduate(repo, job('ON', [forEdit]), base, execute, null, (state, step, round) => {
    if (round === 1 || (round === 2 && step === 'apply')) {
      assert.equal(repo.git('diff', 'HEAD'), '', 'Never expose a placeholder branch while cleanup is incomplete');
      assert.ok(!calls.some(c => c[0] === 'rush'));
    }
    if (step !== 'apply' || round === 3) return {};
    assert.ok(state.failures.length, 'A green mock review cannot settle a retained gate');
    assert.equal(state.files[consumer], render);
    assert.ok(!state.plan.paths.includes('other/src/Unrelated.ts'));
    const drop = (path, before) => ({ path, before, after: '', reason: 'Retire the selected gate' });
    const removeHelper = drop(flightFile, 'export function showToolbar() { return true; }\n');
    if (round === 1) return { edits: [removeHelper] };
    assert.ok(state.failures.some(f => f.diagnostic.includes(consumer)));
    return { edits: [removeHelper, drop(barrel, `export { showToolbar as visible } from './Flights';\n`),
      drop(spec, setup), { path: consumer, before: render, after: 'export const render = () => modern();\n', reason: 'Keep ON' }] };
  }, flightFlow);
  assert.deepEqual(result.validation_results.paths.sort(), [flightFile, barrel, consumer, spec].sort());
  assert.ok(result.validation_results.checks.some(c => c.name === '@example/other' && c.totals?.length));
  assert.equal(readFileSync(join(repo.dir, consumer), 'utf8'), 'export const render = () => modern();\n');
  assert.match(readFileSync(join(repo.dir, spec), 'utf8'), /^it\('shows the toolbar'/);
  assert.doesNotMatch(readFileSync(join(repo.dir, flightFile), 'utf8'), /showToolbar/);
  assert.equal(read(result.evidence).history[0].edits.length, 0);
});

test('Flight refuses a constant exported wrapper even if every Agent returns empty edits and findings', async t => {
  const { repo, job, base, execute, ado, calls } = flightFixture(t, '60539', true);
  await assert.rejects(graduate(repo, job('ON', [forEdit]), base, execute, ado, undefined, flightFlow),
    /Repair budget exhausted.*showToolbar/);
  assert.ok(!calls.some(([c]) => ['apply', 'commit', 'push', 'POST'].includes(c)));
  assert.equal(repo.isDirty(), false);
});

test('Flight restores a removed module without reviving its retired check or hiding a real failure', async t => {
  const helper = 'export function isWikiEnabled() { return true; }';
  const live = 'export const stillUsed = 7;\n';
  const { repo, job, execute, base } = flightFixture(t, '63298', false, { [flightFile]: odbSource + live });
  const inputs = job('ON', [{ path: flightFile, line: 2, before: 'FeatureOverrides.isFeatureEnabled({ ODB: 63298 })', after: 'true' }]);
  let builds = 0;
  const result = await graduate(repo, inputs, base, (cwd, exe, args) => {
    if (args[0] === 'build' && ++builds === 1) throw Object.assign(new Error('build failed'), { diagnostic: 'Missing stillUsed' });
    return execute(cwd, exe, args);
  }, null, (state, step, round) => {
    if (step !== 'apply') return {};
    if (round === 1) return { edits: [{ path: flightFile, delete: true, reason: 'Remove gate file' }] };
    const restore = { path: flightFile, restore: true, reason: 'Restore the independent export' };
    if (round === 2) return { edits: [restore] };
    assert.ok(state.failures.some(f => f.diagnostic === 'Missing stillUsed'));
    assert.ok(state.failures.some(f => f.diagnostic.includes('isWikiEnabled')));
    assert.ok(state.restorable[flightFile].includes(helper));
    return { edits: [{ ...restore, before: state.restorable[flightFile], after: live }] };
  }, flightFlow);
  assert.equal(readFileSync(join(repo.dir, flightFile), 'utf8'), live);
  assert.equal(read(result.evidence).history[1].edits.length, 0);
});

test('Flight includes unchanged wrapper consumers in the pending cleanup, not mere text matches', async t => {
  const { repo, job, base, execute } = flightFixture(t, '60539', false, {
    [consumer]: consumerSource,
    'other/package.json': JSON.stringify({ name: '@example/other', scripts: { '_phase:test': 'unit' } }),
    'other/src/Comment.ts': '// showToolbar\n'
  });
  const initial = await executeFlight(repo, job('ON', [forEdit]), base);
  assert.deepEqual(initial.plan.paths, [flightFile, consumer]);
  const { context } = advanceFlight(repo, { step: 'diagnose', context: initial.context }, mkdtempSync(join(base, 'check-')), execute);
  const state = read(context);
  assert.equal(state.files[consumer], consumerSource);
  assert.equal(state.pendingSelection, true);
  assert.deepEqual(state.checks, []);
  assert.ok(state.failures.some(f => f.diagnostic.includes(consumer)));
  assert.deepEqual(state.paths, [flightFile]);
});

test('Flight preserves staged user changes since the Agent checkout', async t => {
  const { repo, job, base, write, calls } = flightFixture(t, '60539', false, { [consumer]: consumerSource });
  const inputs = job('ON', [forEdit]);
  write(consumer, consumerSource + 'export const unrelated = true;\n');
  repo.git('add', consumer);
  await assert.rejects(executeFlight(repo, inputs, base), /not clean/);
  assert.equal(repo.git('diff', '--cached', '--name-only').trim(), consumer);
  assert.ok(!calls.some(([cmd]) => ['restore', 'switch'].includes(cmd)));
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

test('Flight FoR publishes only the validated draft without invoking X-Killer', async t => {
  const { repo, job, base, execute, ado, calls } = flightFixture(t, '60539', true);
  const result = await graduate(repo, job('ON', [forEdit]), base, execute, ado, (state, step, round) =>
    step === 'apply' && round === 1 ? { edits: [{ path: flightFile, before: 'export function showToolbar() { return true; }\n',
      after: '', reason: 'Retire the helper' }] } : {}, flightFlow);
  assert.doesNotMatch(repo.git('show', `${result.validation_results.head}:${flightFile}`), /showToolbar/);
  assert.equal(result.validation_results.branch, 'user/demo/graduate-flight-run-1');
  assert.equal(repo.branch(), 'main');
  assert.match(result.pr_url, /pullrequest\/42$/);
  assert.equal(calls.filter(c => c[0] === 'POST').length, 1);
  assert.equal(read(result.evidence).plan.direction, 'ON');
  assert.ok(!calls.some(c => c.includes('flight-killer') || c.includes('@msinternal/x-killer')));
});

test('Flight FoR cannot deliver a partial result when the same expression appears twice', async t => {
  const { repo, job, base, calls } = flightFixture(t, '60539', false, {
    [flightFile]: flightSource + `export const duplicate = () => ${forCall};\n`
  });
  await assert.rejects(executeFlight(repo, job('ON', [forEdit]), base), /Missing.*Flights\.ts:6/);
  assert.equal(repo.isDirty(), false);
  assert.ok(!calls.some(c => ['push', 'POST', 'restore'].includes(c[0])));
});

test('Flight blocks an Agent edit to a sibling control before it changes the checkout', async t => {
  const { repo, job, base, execute } = flightFixture(t, 'Demo Feature');
  const dir = () => mkdtempSync(join(base, 'job-'));
  const initial = await executeFlight(repo, job('ON', ecsEdits), dir());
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
  assert.deepEqual(sourceOf(3, 'workspace'), ['McPrepareOdspWebDependencies', 'workspace']);
  assert.deepEqual(sourceOf(14, 'workspace'), ['McSyncOdspWeb', 'workspace']);
  assert.ok(Buffer.byteLength(text) <= 65536);
  for (const n of graph.nodes.filter(n => n.properties.aux_id)) {
    assert.equal(n.properties.aux_id, 'tonghaoch/mc-automation-nodes');
    assert.equal(n.properties.ver, flight ? 'v0.0.11' : 'v0.0.6');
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
    assert.equal(node(3).type, 'McFlightRequest');
    assert.equal(node(3).inputs.find(i => i.name === 'flight').type, 'STRING');
    assert.equal(node(3).inputs.find(i => i.name === 'graduate_to').type, 'COMBO');
    assert.deepEqual(node(3).widgets_values, ['', 'Choose ON or OFF', false]);
    assert.deepEqual(sourceOf(3, 'create_pr'), sourceOf(31, 'create_pr'));
    assert.deepEqual(sourceOf(5, 'code'), ['McFlightRequest', 'code']);
    assert.deepEqual(sourceOf(5, 'files'), ['McFlightRequest', 'files']);
    assert.deepEqual(sourceOf(5, 'codespace'), ['FactoryLoadCodespace', 'CODESPACE']);
    assert.deepEqual(sourceOf(5, 'skills'), [template.endsWith('-inline') ? 'FactoryLoadSkillText' : 'FactoryLoadSkill', 'SKILLS']);
    assert.equal(node(10).type, 'McExecuteFlight');
    assert.deepEqual(sourceOf(10, 'request'), ['McFlightRequest', 'request']);
    assert.deepEqual(sourceOf(10, 'response'), ['FactoryAgent', 'new_files']);
    assert.equal(graph.links.find(l => l[0] === node(10).inputs.find(i => i.name === 'response').link)[1], 5);
    assert.deepEqual(sourceOf(31, 'plan'), ['McExecuteFlight', 'plan']);
    assert.equal(node(31).type, 'McPublishFlightGraduation');
    assert.equal(node(17).type, 'McCheckFlightGraduation');
    assert.doesNotMatch(text, /McDetect|FactoryApproval|approved_targets|flight-analysis|ks-context\.json|after approval/i);
    assert.deepEqual(graph.nodes.filter(n => n.type === 'FactoryAgent').map(n => n.id), [5, 18, 20, 22, 24, 26, 28]);
  }
  const inline = template.endsWith('-inline');
  const prefix = flight ? 'flight' : 'ks';
  const skills = [[15, `${prefix}-cleanup-and-repair`], [16, `${prefix}-review`]];
  skills.push([4, flight ? 'flight-graduate' : 'ks-analysis']);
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
