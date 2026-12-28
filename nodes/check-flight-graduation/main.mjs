import { join } from 'node:path';
import { command, requireThat, runNode } from './workspace.mjs';
import { assertCurrent, digest, handoff, inspect, planOf, readJson, rounds } from './patch.mjs';
import { applyEdits, snapshot } from './repair.mjs';
import { runProjectTests } from './test-evidence.mjs';
import * as policy from './policy.mjs';

function validate(repo, state, exec, final = false) {
  const patch = inspect(repo, state);
  if (final) requireThat(digest(patch.text) === state.patchHash, 'Patch changed before final validation.');
  state.patchHash = digest(patch.text);
  state.paths = patch.paths;
  state.checks = [];
  state.failures = [];
  if (policy.family === 'flight') state.failures.push(...policy.remainingDeclarations(repo, state.plan));
  if (policy.family === 'bug') {
    delete state.after;
    policy.checkProtection(repo, state);
  }
  const { sha } = planOf(state).workspace;
  try {
    repo.git('diff', '--check', sha);
    state.checks.push({ label: 'git diff --check' });
  } catch (error) {
    if (!error.diagnostic || !/whitespace|blank line at EOF/i.test(error.diagnostic)) throw error;
    state.failures.push({ label: 'git diff --check', error: error.message, diagnostic: error.diagnostic });
  }
  function check(name, action) {
    let label;
    function run(cwd, exe, args) {
      label = `${exe} ${args.join(' ')}`;
      console.log(`${name}: ${label}`);
      return exec(cwd, exe, args, { label, diagnostics: true });
    }
    try {
      const evidence = action(run);
      state.checks.push({ name, label, ...evidence });
      return true;
    } catch (error) {
      if (!error.diagnostic) throw error;
      state.failures.push({ name, label, error: error.message, diagnostic: error.diagnostic });
      return false;
    }
  }
  for (const [name, folder] of patch.projects) {
    const pkg = JSON.parse(repo.git('show', `${sha}:${folder}/package.json`));
    requireThat(pkg.name === name && pkg.scripts?.['_phase:test'], `No verified Rush test phase for ${name}.`);
    const project = join(repo.dir, folder);
    if (!check(name, run => { run(repo.dir, 'rush', ['build', '-t', name]); })) continue;
    if (pkg.scripts.lint) check(name, run => { run(project, 'rushx', ['lint']); });
    check(name, run => runProjectTests(repo.dir, project, name, run));
  }
  if (policy.family === 'bug' && !state.failures.length) {
    assertCurrent(repo, state);
    policy.afterRegression(repo, state, exec);
  }
  assertCurrent(repo, state);
  if (final) {
    requireThat(!state.failures.length, `Final validation failed: ${state.failures.map(f => f.label).join(', ')}.`);
  } else {
    snapshot(repo, state, patch);
  }
}

function recordReview(state, findings) {
  requireThat(Array.isArray(findings) && findings.length <= 50 && findings.every(f =>
    f && typeof f.path === 'string' && (Object.hasOwn(state.files ?? {}, f.path) || state.paths.includes(f.path)) &&
    [f.problem, f.fix].every(s => typeof s === 'string' && s.trim() && s.length <= 1000)),
  'Expected concrete findings with a scoped path, problem and fix.');
  requireThat(!state.settled || !findings.length, 'Unexpected findings on a settled handoff.');
  if (!state.edits.length && state.findings.length) {
    for (const prior of state.findings) {
      if (!findings.some(f => f.path === prior.path && f.problem === prior.problem)) findings.push(prior);
    }
  }
  requireThat(findings.length <= 50, 'Too many unresolved findings for one review.');
  state.findings = findings;
  state.history.push({ round: state.round, patchHash: state.patchHash, edits: state.edits, checks: state.checks,
    failures: state.failures, findings, passThrough: Boolean(state.settled) });
  state.settled = !state.pendingSelection && !findings.length && !state.failures.length;
  if (state.settled) {
    delete state.files;
    delete state.diff;
    delete state.restorable;
  }
  if (state.round === rounds) state.phase = 'final';
  else {
    state.round++;
    state.phase = 'apply';
  }
}

export function advance(repo, { context, step, response }, dir = process.env.TMPDIR, exec = command) {
  const state = readJson(context);
  requireThat(step === state.phase && Number.isInteger(state.round) && state.round >= 1 && state.round <= rounds,
    'Wrong workflow phase or round.');
  try {
    assertCurrent(repo, state);
    if (step === 'diagnose') {
      if (policy.family !== 'flight' || !state.pendingSelection) validate(repo, state, exec);
      state.initial = { patchHash: state.patchHash, checks: state.checks, failures: state.failures,
        ...state.pendingSelection && { pendingSelection: true } };
      state.findings = [];
      state.phase = 'apply';
    } else if (step === 'final') {
      requireThat(state.settled && state.history.length === rounds && !state.failures.length && !state.findings.length,
        `Repair budget exhausted: ${state.failures.length} failed checks and ${state.findings.length} unresolved findings. ${state.pendingSelection ? state.failures[0]?.diagnostic : 'Inspect the last context.'}`);
      validate(repo, state, exec, true);
      state.phase = 'verified';
    } else {
      const reply = readJson(response, 2 * 1024 * 1024);
      requireThat(reply.id === state.id, 'Stale Agent response for a different patch or round.');
      if (step === 'apply') {
        const applied = applyEdits(repo, state, reply.edits, dir);
        state.edits = (applied ? reply.edits : []).map(({ path, reason, delete: deleted, restore }) =>
          ({ path, reason, action: deleted ? 'delete' : restore ? 'restore' : Object.hasOwn(state.files, path) ? 'replace' : 'create' }));
        if (applied) validate(repo, state, exec);
        state.phase = 'review';
      } else {
        requireThat(step === 'review', 'Invalid review step.');
        recordReview(state, reply.findings);
      }
    }
    const summary = state.pendingSelection ? `Flight cleanup pending in ${state.failures.length} file(s). No patch written. Next: ${state.phase}.` :
      `${step}: ${state.failures.length} failed checks, ${state.findings.length} review findings. Next: ${state.phase}.`;
    return handoff(state, dir, summary);
  } catch (error) {
    throw new Error(`${error.message} Inspect ${state.branch}. No automatic cleanup or retry.`);
  }
}

if (import.meta.main) await runNode(advance);
