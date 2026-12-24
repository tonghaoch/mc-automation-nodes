import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runProjectTests } from '../nodes/check-ks-graduation/test-evidence.mjs';

const name = '@example/editor';
const heft = `[test:jest] PASS lib-commonjs/Editor.test.js (duration: 0.3s, 3953 passed, 0 failed)
[test:jest] Tests finished:
[test:jest]   Successes: 3953
[test:jest]   Failures: 0
[test:jest]   Total: 3953`;
const jest = 'Tests:  2 passed, 2 total';
const xml = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="jest tests" tests="2" failures="0" errors="0">
  <testsuite name="Editor" tests="2" failures="0" errors="0" skipped="0">
    <testcase name="first"/><testcase name="second"/>
  </testsuite>
</testsuites>`;

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(process.cwd(), '.fixture-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'editor');
  const reports = join(project, 'jest-output');
  const telemetry = join(root, 'common/temp/telemetry');
  mkdirSync(reports, { recursive: true });
  mkdirSync(telemetry, { recursive: true });
  function report(text) {
    const temp = join(reports, 'next.xml');
    writeFileSync(temp, text);
    renameSync(temp, join(reports, 'JUnit.xml'));
  }
  let serial = 0;
  function operation(result = 'SUCCESS', target = name) {
    writeFileSync(join(telemetry, `telemetry_${++serial}.json`), JSON.stringify([{
      name: 'test', result: 'Succeeded', extraData: { '--only': target },
      operationResults: {
        [`${target} (build)`]: { result: 'SKIPPED' },
        [`${target} (test)`]: { result, wasExecutedOnThisMachine: result.startsWith('SUCCESS') }
      }
    }]));
  }
  const calls = [];
  function run(primary, local) {
    return runProjectTests(root, project, name, (cwd, executable, args) => {
      calls.push([cwd, executable, ...args]);
      if (executable === 'rush') {
        assert.equal(cwd, root);
        assert.deepEqual(args, ['test', '-o', name, '--include-phase-deps', '--verbose']);
        return primary();
      }
      assert.deepEqual([cwd, executable, ...args], [project, 'rushx', '_phase:test']);
      return local();
    });
  }
  return { operation, report, run, calls };
}

test('accept the ODSP Heft aggregate once, not per-file passes or skipped dependencies', t => {
  const { operation, run } = fixture(t);
  const result = run(() => { operation(); return heft.replaceAll('\n', '\r\n'); });
  assert.deepEqual(result.totals, ['3953 passed', '0 failed', '3953 total']);
  assert.equal(result.evidence, 'heft');
  assert.equal(run(() => { operation(); return jest; }).evidence, 'jest');
});

test('accept a fresh JUnit report without console totals, never a previous invocation or a conflicting report', t => {
  const { operation, report, run } = fixture(t);
  const result = run(() => { operation(); report(xml); return 'Rush completed'; });
  assert.equal(result.evidence, 'junit');
  assert.ok(result.totals.includes('2 passed'));
  assert.throws(() => run(() => { operation(); return ''; }), /passing test count/);
  assert.throws(() => run(() => { operation(); report(xml); return heft; }), /conflict/i);
  assert.throws(() => run(() => { operation(); report(xml); return 'Tests: 1 failed, 1 passed, 2 total'; }), /passing test count/);
});

test('recognize successful local warnings, non-summary labels and prefixed Jest counts without masking failures', t => {
  const { operation, report, run, calls } = fixture(t);
  const warning = heft.replace('  Total:', '  Test suites with unchecked snapshots: 1\n[test:jest]   Total:');
  const result = run(() => { operation('SUCCESS WITH WARNINGS'); return warning; });
  assert.equal(result.rushResult, 'SUCCESS WITH WARNINGS');
  assert.equal(result.evidence, 'heft');
  assert.equal(calls.length, 1);
  const prefix = `Tests: running the Editor suite\n[${name} (test)] `;
  assert.equal(run(() => { operation(); report(xml); return prefix + jest; }).evidence, 'jest+junit');
  assert.throws(() => run(() => { operation(); report(xml); return prefix + 'Tests: 1 failed, 1 passed, 2 total'; }),
    /passing test count/);
  assert.throws(() => run(() => { operation('SUCCESS WITH WARNINGS'); return warning.replace('Failures: 0', 'Failures: 2'); }),
    /passing test count/);
});

test('fail closed on incomplete or failing test evidence even with a successful command', t => {
  const { operation, report, run } = fixture(t);
  for (const text of [heft.split('\n')[0], heft.replace('Total: 3953', ''), heft.replace('Failures: 0', 'Failures: 1'),
    heft.replace('Total: 3953', 'Total: 3952'), heft.replaceAll('3953', '0'), `${jest}\nTests: 1 failed, 1 total`,
    'Tests: 0 passed, 2 skipped, 2 total', 'Tests: 1 passed, 2 total', 'Tests: 1 passed']) {
    assert.throws(() => run(() => { operation(); return text; }), /passing test count|conflict/i);
  }
  for (const bad of [xml.replace('name="first"/>', 'name="first"><failure/></testcase>'),
    xml.replace('name="second"/>', 'name="second"><error/></testcase>'), xml.replaceAll('tests="2"', 'tests="3"'),
    xml.replaceAll('/>', '><skipped/></testcase>'), xml.slice(0, -15), '<!DOCTYPE a><testsuites/>']) {
    assert.throws(() => run(() => { operation(); report(bad); return jest; }), /JUnit/);
  }
});

test('skip or cache replay must run only the local test phase, ignoring replayed summaries and XML', t => {
  for (const status of ['SKIPPED', 'FROM CACHE']) {
    const { operation, report, run, calls } = fixture(t);
    const result = run(() => { operation(status); report(xml); return jest; }, () => heft);
    assert.equal(result.rushResult, status);
    assert.equal(result.evidence, 'heft');
    assert.ok(result.totals.includes('3953 passed'));
    assert.equal(calls.length, 2);
    assert.throws(() => run(() => { operation(status); report(xml); return jest; }, () => ''), /passing test count/);
    assert.throws(() => run(() => { operation(status); return ''; }, () => { throw new Error('phase failed'); }), /phase failed/);
  }
});

test('do not infer a pass from another package, stale or ambiguous telemetry, or retry failures', t => {
  const { operation, run, calls } = fixture(t);
  operation();
  assert.throws(() => run(() => jest), /operation/i);
  assert.throws(() => run(() => { operation('SUCCESS', '@example/other'); return jest; }), /operation/i);
  assert.throws(() => run(() => { operation(); operation(); return jest; }), /operation/i);
  assert.throws(() => run(() => { operation('FAILURE'); return jest; }), /operation/i);
  assert.throws(() => run(() => { throw new Error('test failed'); }), /test failed/);
  assert.equal(calls.length, 5);
});
