import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { fingerprint } from './test-evidence.mjs';
import { requireThat } from './workspace.mjs';

export function probe(repo, test, exec) {
  const project = join(repo.dir, test.folder);
  const output = join(project, 'jest-output', 'JUnit.xml');
  const prior = fingerprint(output);
  const file = 'lib-commonjs/' + test.path.slice(test.folder.length + 5).replace(/\.tsx?$/, '.js');
  const args = ['_phase:test', '--test-path-pattern', `/${file.replaceAll('.', '\\.')}$`];
  const label = `rushx ${args.join(' ')}`;
  const evidence = { name: test.package, label, path: test.path, title: test.title, testHash: test.hash };
  const unproven = reason => ({ ...evidence, outcome: 'inconclusive', reason });
  let exit = 0;
  try {
    exec(project, 'rushx', args, { label, diagnostics: true });
  } catch (error) {
    if (!error.diagnostic || !Number.isInteger(error.exitCode)) throw error;
    exit = error.exitCode;
  }
  const current = fingerprint(output);
  if (!current || prior === current) return unproven('The named regression has no fresh JUnit report.');
  const reader = fileURLToPath(new URL('./read-regression.py', import.meta.url));
  const child = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-S', reader], {
    input: Buffer.concat([Buffer.from(JSON.stringify({ ...test, file, project: project.replaceAll('\\', '/') }) + '\n'), readFileSync(output)]),
    encoding: 'utf8', timeout: 30_000, maxBuffer: 8192
  });
  if (child.error) throw new Error(`Cannot read named JUnit evidence: ${child.error.code}.`);
  if (child.status !== 0) return unproven('JUnit does not prove a unique executed case with the declared assertion result.');
  const result = JSON.parse(child.stdout);
  if (exit !== (result.outcome === 'passed' ? 0 : 1)) return unproven('Test exit and named JUnit evidence disagree.');
  return { ...evidence, ...result, exit };
}

export function sameRegression(before, after) {
  return after?.outcome === 'passed' && after.case === before.case && after.file === before.file &&
    after.testHash === before.testHash && isDeepStrictEqual(after.suite, before.suite);
}

export function afterRegression(repo, state, exec) {
  const { test, before } = state.plan;
  const after = probe(repo, test, exec);
  state.after = { ...after, patchHash: state.patchHash };
  requireThat(before.outcome === 'reproduced' && before.testHash === test.hash, 'Missing BEFORE proof.');
  if (!sameRegression(before, after)) {
    const reason = after.reason ?? 'The same named regression did not pass.';
    state.failures.push({ name: test.package, label: after.label, error: reason, diagnostic: reason });
  } else {
    state.checks.push(state.after);
  }
}
