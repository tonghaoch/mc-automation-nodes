import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { checkout, command, parser } from '../nodes/sync-odsp-web/workspace.mjs';
import { linkedAssertion } from '../nodes/reproduce-ado-bug/assertion.mjs';
import { checkProtection } from '../nodes/check-ado-bug/policy.mjs';

const url = 'https://dev.azure.com/onedrive/ODSP-Web/_workitems/edit/123';
const entry = 'editor/src/Selection.ts';
const original = 'export function selected() { return false; }\n';
const testPath = 'editor/src/Selection.test.ts';
const title = 'ADO 123: retains selection on refresh';
const testSource = `import { selected } from './Selection';\ntest('${title}', () => { expect(selected()).toBe(true); });\n`;
const load = async () => import('../nodes/load-ado-bug/main.mjs');

function fixture(t, draft = false, extraFiles = {}) {
  const root = realpathSync(mkdtempSync(join(process.cwd(), '.fixture-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const temp = () => mkdtempSync(join(root, 'step-'));
  const dir = temp();
  const write = (path, data) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), data);
  };
  const git = (...args) => command(dir, 'git', args);
  git('init', '--initial-branch=main');
  git('config', 'core.autocrlf', 'false');
  git('config', 'user.email', 'fixture@example.org');
  git('config', 'user.name', 'Fixture');
  write('.gitignore', 'common/temp/\neditor/jest-output/\n');
  write('rush.json', '{"projects":[{"packageName":"@example/editor","projectFolder":"editor"}]}');
  write('editor/package.json', JSON.stringify({ name: '@example/editor', scripts: { '_phase:test': 'heft', lint: 'lint' } }));
  write(entry, original);
  for (const [path, text] of Object.entries(extraFiles)) write(path, text);
  git('add', '.');
  git('commit', '-m', 'Baseline');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  if (draft) {
    const origin = temp();
    command(origin, 'git', ['init', '--bare']);
    git('remote', 'add', 'origin', origin);
  }
  const calls = [];
  const space = { name: 'example', repository: 'odsp-microsoft/odsp-web-codespaces' };
  const repo = checkout(dir, space, 'bug-run', (cwd, exe, args, options) => {
    if (args[0] === 'remote') return 'https://dev.azure.com/onedrive/ODSP-Web/_git/odsp-web';
    if (args[0] === 'push' || args[0] === 'ls-remote') {
      assert.ok(draft, 'Unexpected remote operation.');
      calls.push(args);
    }
    return command(cwd, exe, args, options);
  });
  const item = { id: 123, rev: 7, fields: {
    'System.Title': 'Selection disappears', 'System.WorkItemType': 'Bug', 'System.State': 'Active',
    'System.TeamProject': 'ODSP-Web', 'System.AreaPath': 'ODSP-Web\\Editor', 'System.Tags': 'Editor',
    'System.Description': '<b>Refresh</b> clears selection.', 'Microsoft.VSTS.TCM.ReproSteps': 'Select then refresh.',
    'Microsoft.VSTS.Common.AcceptanceCriteria': 'Selection is retained.'
  }, relations: [] };
  let posted;
  const ado = {
    getToken: () => 'fixture-only',
    async request(uri, options) {
      calls.push([options.method, uri]);
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, 'Bearer fixture-only');
      assert.equal(new URL(uri).origin, 'https://dev.azure.com');
      if (draft && uri.includes('/pullrequests')) {
        if (options.method === 'POST') {
          assert.equal(posted, undefined);
          posted = JSON.parse(options.body);
          assert.equal(posted.isDraft, true);
          assert.match(posted.title, /Bug 123/);
          assert.equal(posted.targetRefName, 'refs/heads/main');
          assert.match(posted.description, /revision 7/);
          return Response.json({ pullRequestId: 27 });
        }
        return Response.json({ ...posted, pullRequestId: 27, status: 'active', createdBy: { id: 'owner' },
          lastMergeSourceCommit: { commitId: git('rev-parse', posted.sourceRefName).trim() } });
      }
      assert.equal(options.method, 'GET');
      if (uri.includes('/connectionData?')) return Response.json({ authenticatedUser: {
        id: 'owner', properties: { Account: { $value: 'demo@microsoft.com' } }
      } });
      if (uri.includes('/comments?')) return Response.json({ comments: [{ id: 1, text: 'Happens after refresh.' }] });
      if (uri.includes('/attachments/abc')) return new Response('Selection failure\nAuthorization: Bearer fixture-only');
      if (uri.includes('/attachments/')) return new Response(Buffer.from('89504e470d0a1a0a00000000', 'hex'), { headers: { 'content-type': 'image/png' } });
      assert.match(uri, /\/workitems\/123\?/i);
      return Response.json(item);
    }
  };
  const inputs = { workspace: repo.workspace(), bug_url: url, create_pr: draft };
  return { dir, temp, write, repo, inputs, item, ado, calls };
}

const read = file => JSON.parse(readFileSync(file.path));
function reply(temp, value) {
  const path = join(temp(), 'reply.json');
  writeFileSync(path, JSON.stringify(value));
  return [{ path, mediaType: 'application/json' }];
}

test('Bug templates take a single URL, use two exclusive pause lanes and default to local only', () => {
  for (const suffix of ['', '-inline']) {
    const file = `example_workflows/ado-bug-investigation-and-fix${suffix}.json`;
    assert.ok(existsSync(file), `Missing Bug workflow: ${file}`);
    const text = readFileSync(file, 'utf8');
    const { nodes, links } = JSON.parse(text);
    assert.ok(Buffer.byteLength(text) <= 65536 && nodes.length <= 200);
    const byType = type => nodes.filter(n => n.type === type);
    const source = (node, name) => {
      const id = node.inputs.find(i => i.name === name).link;
      const edge = links.find(l => l[0] === id);
      return nodes.find(n => n.id === edge[1]);
    };
    const [loader] = byType('McLoadAdoBug');
    assert.equal(loader.widgets_values[0], '');
    assert.equal(source(loader, 'workspace').type, 'McSyncOdspWeb');
    const [toggle] = byType('PrimitiveBoolean');
    assert.equal(toggle.widgets_values[0], false);
    assert.equal(source(loader, 'create_pr'), toggle);
    assert.equal(source(byType('McPublishBugFix')[0], 'create_pr'), toggle);
    assert.equal(byType('FactoryApproval').length, 2);
    for (const n of byType('FactoryApproval')) {
      assert.equal(source(n, 'item').widgets_values[0], 'pause');
      const downstream = links.filter(l => l[1] === n.id);
      assert.equal(downstream.length, 1);
      assert.equal(nodes.find(node => node.id === downstream[0][3]).type, 'PreviewAny');
    }
    const agents = byType('FactoryAgent');
    assert.equal(source(agents[0], 'code'), loader);
    assert.equal(source(agents[1], 'files').widgets_values[0], 'continue');
    assert.equal(source(agents[2], 'files').widgets_values[0], 'continue');
    assert.equal(source(source(agents[2], 'files'), 'context').type, 'McReproduceBug');
    for (const agent of agents) {
      assert.equal(source(agent, 'skills').type, suffix ? 'FactoryLoadSkillText' : 'FactoryLoadSkill');
      assert.equal(agent.widgets_values[1], false);
      if (agent !== agents[0]) assert.equal(agent.inputs.find(i => i.name === 'code').link, null);
    }
    for (const n of nodes.filter(n => n.properties.aux_id)) {
      assert.equal(n.properties.ver, 'v0.0.9');
      assert.equal(source(n, 'codespace').type, 'FactoryLoadCodespace');
    }
  }
});

test('Bug intake binds the revision and pinned code, reads comments and only follows trusted attachments', async t => {
  const f = fixture(t);
  const { loadBug } = await load();
  const id = '12345678-0000-4000-8000-123456789012';
  f.item.relations.push({ rel: 'AttachedFile', url: `https://dev.azure.com/onedrive/_apis/wit/attachments/${id}`,
    attributes: { name: 'bug.png' } }, { rel: 'AttachedFile', url: 'https://example.org/private.png' },
    { rel: 'AttachedFile', url: 'https://dev.azure.com/onedrive/_apis/wit/attachments/abcdef12-0000-4000-8000-123456789012',
      attributes: { name: 'selection.log' } });
  const got = await loadBug(f.repo, { ...f.inputs, bug_url: 'https://onedrive.visualstudio.com/ODSP-Web/_workitems/edit/123?view=details' }, f.temp(), f.ado);
  assert.equal(got.record.bug.rev, 7);
  assert.equal(got.record.bug.id, 123);
  assert.deepEqual(got.code, { repository: f.inputs.workspace.repository, sha: f.inputs.workspace.sha });
  const body = read(got.files[0]);
  assert.match(JSON.stringify(body), /Happens after refresh/);
  assert.match(JSON.stringify(body), /Select then refresh/);
  assert.match(body.info.attachments[0], /Selection failure/);
  assert.match(got.record.bug.symptom.acceptance, /Selection is retained/);
  assert.ok(body.omitted.some(s => s.includes('not followed')));
  assert.ok(got.files.some(file => file.mediaType === 'image/png'));
  assert.doesNotMatch(JSON.stringify(body), /fixture-only|Bearer/);
  assert.equal(f.repo.isDirty(), false);
});

test('Bug intake refuses foreign hosts, wrong IDs, non-Bugs and access failures without writing', async t => {
  const f = fixture(t);
  const { loadBug } = await load();
  const run = (bug_url, ado = f.ado) => loadBug(f.repo, { ...f.inputs, bug_url }, f.temp(), ado);
  for (const bad of [url.replace('/onedrive/', '/another/'), url.replace('dev.azure.com', 'example.org'), url.replace('123', '0'),
    url.replace('dev.azure.com', 'user@dev.azure.com'), url.replace('_workitems/edit', '_git/project/pullrequest')]) {
    await assert.rejects(run(bad), /link|URL/i);
  }
  assert.equal(f.calls.length, 0);
  await assert.rejects(run(url, { ...f.ado, request: async () => new Response('private', { status: 403 }) }), /403/);
  f.item.id = 456;
  await assert.rejects(run(url), /identity|ID/i);
  f.item.id = 123;
  f.item.fields['System.WorkItemType'] = 'Task';
  await assert.rejects(run(url), /Bug/);
  assert.equal(f.repo.isDirty(), false);
});

const analysis = {
  decision: 'IN_SCOPE', expected: 'Selection is retained', actual: 'Selection is cleared',
  rootCause: 'The selector unconditionally returns false on refresh.', reproduction: 'Call selected() after refresh.',
  evidence: [{ path: entry, line: 1, excerpt: 'function selected()' }]
};
const regression = { path: testPath, title, source: testSource, expected: 'true', received: 'false' };

test('Bug admission follows the selected value, not a decoy import or an unrelated literal', () => {
  const ts = parser(process.cwd());
  const linked = (body, imports = '') => {
    const text = `${imports}\nimport { selected } from './Selection';\ntest('${title}', () => { ${body} });`;
    return linkedAssertion(ts, ts.createSourceFile(testPath, text, ts.ScriptTarget.Latest, true), title, [entry], true);
  };
  for (const body of [
    'const r = { actual: false, unused: selected }; expect(r.actual).toBe(true);',
    'expect(false && selected()).toBe(true);',
    'const ignore = () => false; expect(ignore(selected())).toBe(true);',
    'const items = [false, selected()]; expect(items[0]).toBe(true);'
  ]) assert.equal(linked(body), false, body);
  assert.equal(linked('const r = selected(); expect(r.value).toBe(true);'), true);
  assert.equal(linked('const r = renderHook(() => selected()); expect(r.result.current).toBe(true);',
    `import { renderHook } from '@testing-library/react';`), true);
});

test('Bug rollback preserves meaningful regular-expression whitespace outside the fix', t => {
  const dir = realpathSync(mkdtempSync(join(process.cwd(), '.fixture-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'editor/src'), { recursive: true });
  const other = `export function isSpace(s: string) { return /^ $/.test(s); }\n`;
  const repo = { dir, git: () => original + other };
  const state = { paths: [entry], failures: [], plan: { workspace: { sha: 'base' }, test: { path: testPath },
    killSwitch: { name: 'isAdo123FixKSActivated', guid: 'ABCDEF12-1234-4000-8000-123456789ABC', date: '12/28/2026', alias: 'demo' } } };
  const candidate = fixes(state)[0].after + other;
  writeFileSync(join(dir, entry), candidate);
  checkProtection(repo, state);
  assert.deepEqual(state.failures, []);
  writeFileSync(join(dir, entry), candidate.replace('/^ $/', '/^$/'));
  checkProtection(repo, state);
  assert.equal(state.failures[0]?.label, 'KillSwitch');
});

async function investigate(f, proposal = analysis) {
  const { loadBug } = await load();
  const { assess } = await import('../nodes/assess-ado-bug/main.mjs');
  const { record } = await loadBug(f.repo, f.inputs, f.temp(), f.ado);
  f.record = record;
  const response = reply(f.temp, { id: record.id, ...proposal });
  const result = await assess(f.repo, { record, response }, f.temp(), f.run, f.ado);
  return result.context;
}

test('Out-of-scope and uncertain Bugs route only to acknowledgement, never installation or edits', async t => {
  const f = fixture(t, false, { 'editor/src/__fixtures__/Selection.ts': original });
  f.run = () => assert.fail('No commands before scope is established.');
  const { routeBug } = await import('../nodes/route-ado-bug/main.mjs');
  for (const decision of ['OUT_OF_SCOPE', 'INSUFFICIENT_EVIDENCE']) {
    const context = await investigate(f, { decision, reason: 'Requires a backend trace', next: 'Contact the service owner' });
    const route = mode => routeBug({ context, route: mode }, f.repo.runId);
    assert.equal(route('pause').report.decision, decision);
    assert.ok(route('continue').skip);
    assert.equal(f.repo.branch(), 'main');
    assert.equal(f.repo.isDirty(), false);
  }
  const stale = await investigate(f, { ...analysis, evidence: [{ path: entry, line: 1, excerpt: 'not actually in source' }] });
  assert.equal(read(stale).report.decision, 'INSUFFICIENT_EVIDENCE');
  const mock = await investigate(f, { ...analysis, evidence: [{ ...analysis.evidence[0], path: 'editor/src/__fixtures__/Selection.ts' }] });
  assert.equal(read(mock).report.decision, 'INSUFFICIENT_EVIDENCE');
});

function runner(f, mode = 'red') {
  let serial = 0;
  return (cwd, exe, args) => {
    f.calls.push([exe, ...args]);
    if (exe === 'rush' && args[0] === 'test') {
      f.write(`common/temp/telemetry/telemetry_${++serial}.json`, JSON.stringify([{
        name: 'test', result: 'Succeeded', extraData: { '--only': '@example/editor' },
        operationResults: { '@example/editor (test)': { result: 'SUCCESS', wasExecutedOnThisMachine: true } }
      }]));
      return 'Tests:  2 passed, 2 total';
    }
    if (exe === 'rushx' && args[0] === '_phase:test') {
      if (mode === 'unavailable') throw new Error('rushx: ENOENT');
      assert.equal(cwd, join(f.dir, 'editor'));
      assert.equal(args[1], '--test-path-pattern');
      assert.match('/code/editor/lib-commonjs/Selection.test.js', new RegExp(args[2]));
      const red = readFileSync(join(f.dir, entry), 'utf8') === original && mode !== 'green';
      const message = mode === 'wrong' ? 'Cannot load mock' : 'expect(received).toBe(expected)\nExpected: true\nReceived: false';
      const body = red ? `<failure>${message}</failure>` : '';
      if (mode !== 'missing') f.write('editor/jest-output/JUnit.xml',
        `<testsuites tests="1" failures="${Number(red)}" errors="0"><testsuite name="${!red && mode === 'different' ? 'Other' : 'Selection'}" tests="1" errors="0" failures="${Number(red)}">` +
        `<testcase classname="Selection &gt; " name="${title} (lib-commonjs/Selection.test.js)">${body}</testcase></testsuite></testsuites>`);
      if (red) throw Object.assign(new Error('Test failed.'), { exitCode: 1, diagnostic: 'FAIL Selection.test.ts' });
      return 'Tests: 1 passed, 1 total';
    }
    assert.ok(['build', 'install', 'lint'].includes(args[0]), `${exe} ${args}`);
    return '';
  };
}

function fixes(state, shared = false) {
  const { guid, name, date, alias, path } = state.plan.killSwitch;
  const wrapper = `import { KillSwitch } from '@msinternal/utilities-killswitch';\n` +
    `export function ${name}() { return KillSwitch.isActivated('${guid}' /* '${date}', '${alias}: selection' */); }\n`;
  const use = shared ? `import { ${name} } from './${name}';\n` : wrapper;
  return [
    ...shared ? [{ path, create: wrapper, reason: 'New rollback control' }] : [],
    { path: entry, before: original, after: use + `export function selected() { return ${name}() ? false : true; }\n`,
      reason: 'Preserve selection with the original fallback' }
  ];
}

async function verified(f, shared = false) {
  const { advance } = await import('../nodes/check-ado-bug/main.mjs');
  const { routeBug } = await import('../nodes/route-ado-bug/main.mjs');
  let { context, plan } = await reproduce(f);
  assert.equal(plan.before.outcome, 'reproduced');
  assert.equal(readFileSync(join(f.dir, entry), 'utf8'), original);
  assert.ok(routeBug({ context, route: 'pause' }, f.repo.runId).skip);
  assert.equal(routeBug({ context, route: 'continue' }, f.repo.runId).report.decision, 'REPRODUCED');
  for (let round = 1; round <= 3; round++) {
    for (const step of ['apply', 'review']) {
      const state = read(context);
      const data = step === 'apply' ? { edits: round === 1 ? fixes(state, shared) : [] } : { findings: [] };
      const response = reply(f.temp, { id: state.id, ...data });
      ({ context } = advance(f.repo, { context, step, response }, f.temp(), f.run));
    }
  }
  ({ context } = advance(f.repo, { context, step: 'final' }, f.temp(), f.run));
  return { context, plan, record: f.record, create_pr: f.inputs.create_pr };
}

test('Bug fix proves the exact same regression and rejects revision drift or a late Draft choice', async t => {
  const f = fixture(t);
  f.run = runner(f);
  const { finish } = await import('../nodes/publish-ado-bug/main.mjs');
  const verifiedInputs = await verified(f);
  const deliver = inputs => finish(f.repo, inputs, f.temp(), f.ado);
  await assert.rejects(deliver({ ...verifiedInputs, create_pr: true }), /publication choice/);
  const result = await deliver(verifiedInputs);
  const proof = result.validation_results;
  assert.equal(proof.before.outcome, 'reproduced');
  assert.equal(proof.after.outcome, 'passed');
  assert.equal(proof.after.testHash, proof.before.testHash);
  assert.equal(proof.after.case, `${title} (lib-commonjs/Selection.test.js)`);
  assert.equal(proof.after.case, proof.before.case);
  assert.equal(proof.patchHash, proof.after.patchHash);
  assert.equal(proof.browser, 'not performed');
  assert.ok(proof.paths.includes(testPath));
  assert.match(readFileSync(result.patch.path, 'utf8'), /new file mode 100644/);
  assert.equal(result.pr_url, '');
  assert.equal(f.repo.branch(), 'bug-preview/bug-run');
  assert.equal(readFileSync(join(f.dir, testPath), 'utf8'), testSource);
  assert.equal(f.calls.filter(c => c[1] === '_phase:test').length, 3);
  f.item.rev++;
  await assert.rejects(deliver(verifiedInputs), /revision/);
  assert.ok(!f.calls.some(c => ['push', 'POST'].includes(c[0])));
});

test('Bug repair rejects test rewrites and cannot settle a green but unguarded change', async t => {
  const f = fixture(t);
  f.run = runner(f);
  const { advance } = await import('../nodes/check-ado-bug/main.mjs');
  let { context } = await reproduce(f);
  const step = (step, data) => advance(f.repo, { context, step,
    response: reply(f.temp, { id: read(context).id, ...data }) }, f.temp(), f.run).context;
  assert.throws(() => step('apply', { edits: [{ path: testPath, before: 'true', after: 'false', reason: 'weaken' }] }), /regression/);
  assert.equal(readFileSync(join(f.dir, testPath), 'utf8'), testSource);
  context = step('apply', { edits: [{ path: entry, before: 'false', after: 'true', reason: 'unguarded' }] });
  assert.equal(read(context).failures[0].label, 'KillSwitch');
  context = step('review', { findings: [] });
  assert.equal(read(context).settled, false);
  assert.throws(() => advance(f.repo, { context, step: 'final' }, f.temp(), f.run), /phase/);
  const state = read(context);
  const [edit] = fixes(state);
  const unguarded = original.replace('false', 'true');
  const unrelated = edit.after.replace('function selected()', 'function unrelated()') + unguarded;
  context = step('apply', { edits: [{ ...edit, before: unguarded, after: unrelated }] });
  assert.equal(read(context).failures[0]?.label, 'KillSwitch', 'The switch must actually restore the old behavior');
});

test('Bug Draft publishes only the verified patch including the new test and shared KillSwitch', async t => {
  const f = fixture(t, true);
  f.run = runner(f);
  const { finish } = await import('../nodes/publish-ado-bug/main.mjs');
  const inputs = await verified(f, true);
  const result = await finish(f.repo, inputs, f.temp(), f.ado);
  assert.match(result.pr_url, /pullrequest\/27$/);
  assert.equal(f.calls.filter(c => c[0] === 'POST').length, 1);
  assert.equal(f.calls.filter(c => c[0] === 'push').length, 1);
  assert.equal(f.repo.branch(), 'main');
  const { head, killSwitch } = result.validation_results;
  assert.equal(f.repo.git('show', `${head}:${testPath}`), testSource);
  assert.ok(f.repo.git('show', `${head}:${killSwitch.path}`).includes(killSwitch.guid));
});

async function reproduce(f, testCase = regression) {
  const { before } = await import('../nodes/reproduce-ado-bug/main.mjs');
  const context = await investigate(f);
  const response = reply(f.temp, { id: read(context).id, test: testCase });
  return before(f.repo, { context, response }, f.temp(), f.run);
}

test('Bug evidence matches the Web rig title and file, never a suffix, other file, duplicate or skipped result', async t => {
  const { probe } = await import('../nodes/check-ado-bug/regression.mjs');
  const dir = realpathSync(mkdtempSync(join(process.cwd(), '.fixture-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const folder = join(dir, 'editor', 'jest-output');
  mkdirSync(folder, { recursive: true });
  const target = { ...regression, folder: 'editor', package: '@example/editor', hash: 'test' };
  const run = (name, extra = '', count = 1) => probe({ dir }, target, () => {
    const testCase = `<testcase name="${name}" ${extra}/>`;
    writeFileSync(join(folder, 'JUnit.xml'), `<testsuite tests="${count}" failures="0">` +
      testCase.repeat(count) + '</testsuite>');
  });
  assert.equal(run(`${title} (lib-commonjs/Selection.test.js)`).outcome, 'passed');
  assert.equal(run(title).outcome, 'passed');
  assert.equal(run(`not ${title}`).outcome, 'inconclusive');
  assert.equal(run(`${title} (lib-commonjs/Other.test.js)`).outcome, 'inconclusive');
  assert.equal(run(title, 'file="lib-commonjs/Other.test.js"').outcome, 'inconclusive');
  assert.equal(run(title, 'status="skipped"').outcome, 'inconclusive');
  assert.equal(run(title, '', 2).outcome, 'inconclusive');
  assert.equal(probe({ dir }, target, () => '').outcome, 'inconclusive');
});

test('Bug BEFORE refuses detached constant assertions and duplicate compiled test stems', async t => {
  const f = fixture(t, false, { 'editor/src/Selection.test.tsx': testSource });
  f.run = runner(f);
  const collision = await reproduce(f);
  assert.equal(read(collision.context).report.decision, 'INCONCLUSIVE');
  const detached = await reproduce(f, { ...regression, path: 'editor/src/Other.test.ts',
    source: testSource.replace('expect(selected())', 'selected(); expect(false)') });
  assert.equal(read(detached.context).report.decision, 'INCONCLUSIVE');
  assert.equal(f.repo.branch(), 'main');
  assert.equal(f.repo.isDirty(), false);
  assert.ok(!f.calls.some(c => c[1] === '_phase:test'));
});

test('Bug retains a clean existing-test baseline through a blocked repair and refuses a different AFTER suite', async t => {
  const f = fixture(t, false, { [testPath]: testSource });
  f.run = runner(f, 'different');
  const { advance } = await import('../nodes/check-ado-bug/main.mjs');
  let { context } = await reproduce(f, { ...regression, source: undefined });
  const step = (step, data) => advance(f.repo, { context, step,
    response: reply(f.temp, { id: read(context).id, ...data }) }, f.temp(), f.run).context;
  context = step('apply', { edits: [] });
  context = step('review', { findings: [{ path: entry, problem: 'Missing fix', fix: 'Guard the corrected selector' }] });
  assert.equal(read(context).settled, false);
  context = step('apply', { edits: fixes(read(context)) });
  assert.ok(read(context).failures.some(x => /regression/.test(x.error)), 'A changed suite must not prove the fix');
});

test('Bug allows an immutable regression with ordinary list GUID fixture data', async t => {
  const f = fixture(t);
  f.run = runner(f);
  const { advance } = await import('../nodes/check-ado-bug/main.mjs');
  const { context } = await reproduce(f, { ...regression, source: `const listId = '12345678-aaaa-4000-8aaa-123456789abc';\n${testSource}` });
  const state = read(context);
  const applied = advance(f.repo, { context, step: 'apply', response: reply(f.temp,
    { id: state.id, edits: fixes(state) }) }, f.temp(), f.run);
  assert.equal(read(applied.context).after.outcome, 'passed');
});

for (const mode of ['green', 'wrong', 'missing', 'unavailable']) {
  test(`Bug BEFORE pauses on ${mode} evidence without a product change`, async t => {
    const f = fixture(t);
    f.run = runner(f, mode);
    const result = await reproduce(f);
    const state = read(result.context);
    assert.equal(state.phase, 'paused');
    assert.equal(state.report.decision, mode === 'green' ? 'NOT_REPRODUCED' : 'INCONCLUSIVE');
    assert.equal(f.repo.branch(), 'main');
    assert.equal(f.repo.isDirty(), false);
    assert.equal(readFileSync(join(f.dir, entry), 'utf8'), original);
    assert.equal(existsSync(join(f.dir, testPath)), false);
    assert.ok(!f.calls.some(c => c[0] === 'POST'));
  });
}
