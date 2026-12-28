import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assertCurrent, currentDiff, digest, editable, handoff, readJson } from './patch.mjs';
import { applyPatch, filePatch, rejectNewSuppressions } from './repair.mjs';
import { probe } from './regression.mjs';
import { linkedAssertion } from './assertion.mjs';
import { command, parser, projectsAt, requireThat, runNode } from './workspace.mjs';

function checkTest(repo, state, proposal) {
  const { plan, files } = state;
  const { path, title, expected, received, source } = proposal;
  requireThat(typeof path === 'string' && editable(path) && /\.(test|spec)\.tsx?$/.test(path) &&
    [title, expected, received].every(s => typeof s === 'string' && s.trim() && s.length <= 300 && !/[\r\n]/.test(s)) &&
    expected.trim() !== received.trim(), 'Expected one named test with distinct Jest expected and received values.');
  const { projectFolder: folder, packageName } = projectsAt(repo, plan.workspace.sha)(path);
  requireThat(plan.scope.includes(folder) && path.startsWith(`${folder}/src/`), 'Test outside the investigated source packages.');
  const filename = join(repo.dir, path);
  const added = source !== undefined;
  if (added) {
    requireThat(typeof source === 'string' && source.trim() && !source.includes('\0') && Buffer.byteLength(source) <= 64 * 1024 &&
      title.startsWith(`ADO ${plan.bug.id}: `), 'New regression requires a bounded source and Bug-specific title.');
    if (!existsSync(dirname(filename))) return { blocked: 'The proposed test directory is missing.' };
    requireThat(realpathSync(dirname(filename)) === dirname(filename), 'Expected an existing regular test directory.');
    const stem = path.replace(/\.tsx?$/, '');
    const siblings = ['.ts', '.tsx', '.js', '.jsx'].map(ext => stem + ext);
    if (siblings.some(sibling => existsSync(join(repo.dir, sibling))) ||
        repo.git('ls-tree', plan.workspace.sha, '--', ...siblings)) {
      return { blocked: 'Another test already owns this compiled file. Select a different test name.' };
    }
    rejectNewSuppressions('', source, path);
  } else {
    requireThat(Object.hasOwn(files, path) && readFileSync(filename, 'utf8') === files[path], 'Existing regression is not in the source snapshot.');
  }
  const text = added ? source : files[path];
  const ts = parser(repo.dir);
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  if (file.parseDiagnostics.length || !linkedAssertion(ts, file, title, plan.paths, added)) {
    return { blocked: 'Cannot tie one supported Jest assertion to a direct import of the investigated product.' };
  }
  return { path, title, expected, received, folder, package: packageName, added, hash: digest(text) };
}

export function before(repo, { context, response }, dir = process.env.TMPDIR, exec = command) {
  const state = readJson(context);
  const { plan } = state;
  const { workspace, bug, createPr } = plan;
  const proposal = readJson(response, 128 * 1024);
  requireThat(state.phase === 'test' && state.report.decision === 'IN_SCOPE' && proposal.id === state.id,
    'Expected a regression proposal for this in-scope investigation.');
  repo.verify(workspace);
  function pause(decision, reason) {
    const report = { bug: bug.url, revision: bug.rev, sha: workspace.sha, decision, reason,
      rootCause: plan.analysis.rootCause, next: 'Supply the missing environment or a deterministic failing test.' };
    return { ...handoff({ phase: 'paused', plan, report }, dir, `${decision}: ${reason}`), plan: null };
  }
  if (typeof proposal.blocked === 'string' && proposal.blocked.trim() && !proposal.test) {
    return pause('INCONCLUSIVE', proposal.blocked.slice(0, 1600));
  }
  requireThat(proposal.test && !proposal.blocked, 'Expected a test or one explicit reproduction blocker.');
  const test = checkTest(repo, state, proposal.test);
  if (test.blocked) return pause('INCONCLUSIVE', test.blocked);
  const pkg = JSON.parse(repo.git('show', `${workspace.sha}:${test.folder}/package.json`));
  if (pkg.name !== test.package || !pkg.scripts?.['_phase:test']) return pause('INCONCLUSIVE', 'The owner has no verified Rush test phase.');
  const branch = createPr ? `user/${bug.alias}/fix-ado-${repo.runId}` : `bug-preview/${repo.runId}`;
  Object.assign(state, { branch, createPr, ownerId: createPr ? bug.ownerId : null, phase: 'apply', round: 1,
    history: [], checks: [], findings: [], edits: [], paths: test.added ? [test.path] : [] });
  plan.test = test;
  const verify = () => repo.clean(branch, workspace.sha);
  repo.verify(workspace);
  repo.git('switch', '-c', branch, workspace.sha);
  try {
    verify();
    if (test.added) {
      applyPatch(repo, dir, filePatch(test.path, null, proposal.test.source), verify);
      repo.git('add', '-N', '--', test.path);
      state.files[test.path] = proposal.test.source;
    }
    state.diff = currentDiff(repo, state);
    state.patchHash = digest(state.diff);
    const changes = repo.git('diff', '--name-only', '-z', workspace.sha);
    requireThat(changes === (test.added ? `${test.path}\0` : '') && digest(readFileSync(join(repo.dir, test.path))) === test.hash,
      'BEFORE must run on the synchronized product with only the selected test added.');
    let result;
    try {
      exec(repo.dir, 'rush', ['build', '-t', test.package], { label: `rush build -t ${test.package}`, diagnostics: true });
      assertCurrent(repo, state);
      result = probe(repo, test, exec);
    } catch (error) {
      const detail = error.diagnostic?.slice(0, 1000) ?? error.message.match(/\b(?:ENOENT|EACCES|ENOBUFS|ENOSPC|ETIMEDOUT)\b/)?.[0];
      if (!detail && error.exitCode === undefined) throw error;
      result = { outcome: 'inconclusive', reason: `BEFORE could not run: ${detail ?? error.message}.` };
    }
    assertCurrent(repo, state);
    if (result.outcome !== 'reproduced') {
      if (test.added) {
        repo.git('restore', '--staged', `--source=${workspace.sha}`, '--', test.path);
        repo.git('apply', '--reverse', '--check', '--', join(dir, 'repair.patch'));
        repo.git('apply', '--reverse', '--', join(dir, 'repair.patch'));
      }
      verify();
      repo.git('switch', 'main');
      repo.verify(workspace);
      return result.outcome === 'passed' ? pause('NOT_REPRODUCED', 'The selected test already passes on the original product.') :
        pause('INCONCLUSIVE', result.reason);
    }
    const sp = plan.paths[0].startsWith('sp-client/');
    const name = `isAdo${bug.id}FixKSActivated`;
    const guid = randomUUID();
    const date = new Intl.DateTimeFormat('en-US', { month: '2-digit', day: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(new Date());
    plan.killSwitch = { name, guid: sp ? guid : guid.toUpperCase(), date, alias: bug.alias,
      path: `${dirname(plan.paths[0])}/${name}.ts` };
    plan.before = { ...result, patchHash: state.patchHash };
    state.report = { decision: 'REPRODUCED', reason: `Confirmed ${test.title} on ${workspace.sha}.` };
    state.failures = [{ label: 'BEFORE', error: 'Original symptom reproduced.',
      diagnostic: `${test.title}: expected ${test.expected}; received ${test.received}.` }];
    return { ...handoff(state, dir, state.report.reason), plan };
  } catch (error) {
    throw new Error(`${error.message} Inspect ${branch} before retrying.`);
  }
}

if (import.meta.main) await runNode(before);
