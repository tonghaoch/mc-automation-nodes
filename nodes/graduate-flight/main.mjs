import { isDeepStrictEqual } from 'node:util';
import { projectsAt, requireThat, runNode } from './workspace.mjs';
import { bindRequest } from './request.mjs';
import { flightPlan, selectedSource } from './scan.mjs';
import { flightSummary, wrapperFailures } from './policy.mjs';
import { contextLimit, digest, editable, handoff, inspect, readJson } from './patch.mjs';
import { applyPatch, filePatch, snapshot } from './repair.mjs';
import { publisher } from './publish.mjs';

export async function executeGraduation(repo, { request, response, create_pr: createPr }, dir = process.env.TMPDIR, ado) {
  const { workspace, flight, direction } = request;
  const expected = bindRequest(repo, { workspace, flight: flight.id, graduate_to: direction, create_pr: createPr });
  requireThat(isDeepStrictEqual(request, expected), 'Flight request or Draft choice changed. Start a new run.');
  const { sha } = workspace;
  const reply = readJson(response, 2 * 1024 * 1024);
  requireThat(reply?.id === request.id && reply.sha === sha && reply.direction === direction,
    'Stale Flight proposal. Check the run, checkout and requested direction.');
  if (reply.decision === 'blocked') {
    throw new Error(`Cannot graduate ${flight.kind} ${flight.id} at ${sha}. See the search Agent's findings. No edits applied.`);
  }
  requireThat(reply.decision === 'graduate', 'Expected a Flight graduation proposal or a blocked result.');
  const plan = flightPlan(repo, request, reply, editable);
  const paths = [...new Set(plan.targets.map(t => t.path))];
  let diff = '';
  if (!plan.retirements.length) {
    for (const path of paths) {
      const text = repo.git('show', `${sha}:${path}`);
      diff += filePatch(path, text, selectedSource(plan, path, text));
      requireThat(Buffer.byteLength(diff) <= contextLimit, 'Flight source patch exceeds 12 MiB.');
    }
  }
  const publish = createPr ? await publisher(repo, ado) : null;
  const branch = publish?.name ?? `flight-preview/${repo.runId}`;
  const state = { plan, scope: plan.scope, branch, createPr, ownerId: publish?.id ?? null, phase: 'diagnose', round: 1, history: [] };
  if (plan.retirements.length) {
    state.pendingSelection = true;
    state.patchHash = digest('');
    state.paths = paths;
    state.checks = [];
    state.failures = wrapperFailures(repo, plan);
    snapshot(repo, state, { paths, projectOf: projectsAt(repo, sha), text: '' });
    for (const ref of plan.retirements) {
      requireThat(Object.hasOwn(state.files, ref.path), `Flight cleanup needs ${ref.path} in the source snapshot.`);
    }
    for (const path of paths) state.files[path] = selectedSource(plan, path, state.files[path]);
  }
  repo.verify(workspace);
  repo.git('switch', '-c', branch, sha);
  try {
    if (state.pendingSelection) repo.clean(branch, sha);
    else {
      applyPatch(repo, dir, diff, () => repo.clean(branch, sha));
      state.patchHash = digest(inspect(repo, state).text);
    }
    return { ...handoff(state, dir, `${flightSummary(plan)} Cleanup and validation pending.`), plan };
  } catch (error) {
    throw new Error(`${error.message} Inspect ${branch}. No automatic cleanup or retry.`);
  }
}

if (import.meta.main) await runNode(executeGraduation);
