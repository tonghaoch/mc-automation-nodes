import { spawnSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { requireThat } from './workspace.mjs';

const notExecuted = new Set(['SKIPPED', 'FROM CACHE']);

export function fingerprint(path) {
  const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!info) return null;
  requireThat(info.isFile() && realpathSync(path) === path && info.size <= 32n * 1024n * 1024n,
    'Expected a regular, bounded test evidence file.');
  return [info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].join(':');
}

function telemetryFiles(dir) {
  const info = lstatSync(dir, { throwIfNoEntry: false });
  if (!info) return [];
  requireThat(info.isDirectory() && realpathSync(dir) === dir, 'Invalid Rush telemetry directory.');
  return readdirSync(dir).filter(file => file.startsWith('telemetry_') && file.endsWith('.json'));
}

function testOperation(dir, previous, name) {
  const records = [];
  for (const file of telemetryFiles(dir)) {
    if (previous.has(file)) continue;
    const path = join(dir, file);
    requireThat(fingerprint(path), `Missing Rush operation record for ${name}.`);
    const entries = JSON.parse(readFileSync(path, 'utf8'));
    for (const entry of entries) {
      if (entry.name === 'test' && entry.extraData?.['--only'] === name) records.push(entry);
    }
  }
  const operation = records[0]?.operationResults?.[`${name} (test)`];
  requireThat(records.length === 1 && records[0].result === 'Succeeded' && operation,
    `Expected one fresh Rush test operation for ${name}. Check common/temp/telemetry.`);
  if (notExecuted.has(operation.result)) return operation.result;
  requireThat(['SUCCESS', 'SUCCESS WITH WARNINGS'].includes(operation.result) && operation.wasExecutedOnThisMachine === true,
    `No successful local Rush test operation for ${name}.`);
  return operation.result;
}

function junitCounts(path) {
  const reader = fileURLToPath(new URL('./read-junit.py', import.meta.url));
  const child = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-S', reader], {
    input: readFileSync(path), encoding: 'utf8', timeout: 30_000, maxBuffer: 4096
  });
  if (child.error) throw new Error(`Cannot read JUnit with Python 3: ${child.error.code}.`);
  requireThat(child.status === 0, 'Invalid, empty or failing JUnit report. Inspect jest-output/JUnit.xml.');
  return JSON.parse(child.stdout);
}

function testCounts(output, report, name) {
  const problem = `No clean passing test count reported for ${name}.`;
  const results = [];
  const lines = stripVTControlCharacters(output).split(/\r?\n/).map(line => line.trim());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.endsWith('[test:jest] Tests finished:') || line === 'Tests finished:') {
      const successes = /(?:^|\[test:jest\]\s+)Successes:\s*(\d+)$/.exec(lines[++i]);
      const failures = /(?:^|\[test:jest\]\s+)Failures:\s*(\d+)$/.exec(lines[++i]);
      if (lines[i + 1]?.includes('Test suites with unchecked snapshots:')) i++;
      const total = /(?:^|\[test:jest\]\s+)Total:\s*(\d+)$/.exec(lines[++i]);
      requireThat(successes && failures && total && Number(failures[1]) === 0, problem);
      results.push({ passed: Number(successes[1]), total: Number(total[1]), source: 'heft' });
    } else {
      const summary = /^(?:\[[^\]]+\]\s*)*Tests:\s*(\d.*)$/i.exec(line);
      if (!summary) continue;
      const counts = new Map();
      for (const part of summary[1].split(',')) {
        const match = /^(\d+)\s+(passed|failed|skipped|todo|total)$/i.exec(part.trim());
        requireThat(match && !counts.has(match[2].toLowerCase()), problem);
        counts.set(match[2].toLowerCase(), Number(match[1]));
      }
      const passed = counts.get('passed');
      const total = counts.get('total');
      requireThat(!counts.get('failed') && total === passed + (counts.get('skipped') ?? 0) + (counts.get('todo') ?? 0), problem);
      results.push({ passed, total, source: 'jest' });
    }
  }
  const xml = report ? junitCounts(report) : null;
  if (xml) results.push({ ...xml, source: 'junit' });
  const first = results[0];
  requireThat(first && Number.isSafeInteger(first.passed) && first.passed > 0 && Number.isSafeInteger(first.total) &&
    first.total >= first.passed && (first.source !== 'heft' || xml || first.total === first.passed), problem);
  requireThat(results.every(r => r.passed === first.passed && r.total === first.total), `Conflicting test evidence for ${name}.`);
  const skipped = first.total - first.passed;
  return {
    evidence: [...new Set(results.map(r => r.source))].join('+'),
    totals: [`${first.passed} passed`, '0 failed', ...skipped ? [`${skipped} skipped`] : [], `${first.total} total`]
  };
}

export function runProjectTests(root, project, name, run) {
  const dir = join(root, 'common', 'temp', 'telemetry');
  const previous = new Set(telemetryFiles(dir));
  const report = join(project, 'jest-output', 'JUnit.xml');
  let before = fingerprint(report);
  let output = run(root, 'rush', ['test', '-o', name, '--include-phase-deps', '--verbose']);
  const rushResult = testOperation(dir, previous, name);
  if (notExecuted.has(rushResult)) {
    // Rush can restore both the console summary and JUnit.xml without executing a single test.
    before = fingerprint(report);
    output = run(project, 'rushx', ['_phase:test']);
  }
  const after = fingerprint(report);
  return { rushResult, ...testCounts(output, after && after !== before ? report : null, name) };
}
