import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { requireThat, runNode } from './workspace.mjs';
import { assertCurrent, digest, inspect, planOf, readJson, rounds } from './patch.mjs';
import { publisher } from './publish.mjs';
import * as policy from './policy.mjs';

const { family } = policy;

export async function finish(repo, inputs, dir = process.env.TMPDIR, ado) {
  const state = readJson(inputs.context);
  const { branch, createPr, patchHash, checks, history } = state;
  const plan = planOf(state);
  requireThat(state.phase === 'verified' && state.settled && history.length === rounds &&
    history.at(-1).patchHash === patchHash && !state.findings.length && !state.failures.length, 'Final verification is required.');
  requireThat(typeof createPr === 'boolean' && createPr === inputs.create_pr, 'The publication choice changed.');
  if (family === 'bug') {
    await policy.verifyDelivery(state, inputs, ado);
  } else if (family === 'flight') {
    requireThat(plan?.targets?.length && isDeepStrictEqual(inputs.plan, plan), 'Flight execution plan changed.');
  } else {
    requireThat(isDeepStrictEqual(inputs.candidates, plan) && isDeepStrictEqual(inputs.approved_targets, plan), 'Approval changed.');
  }
  const { workspace: { sha } } = plan;
  try {
    const patch = inspect(repo, state);
    requireThat(digest(patch.text) === patchHash && isDeepStrictEqual(state.paths, patch.paths), 'Final patch changed.');
    const packages = [...patch.projects.keys()];
    for (const name of packages) {
      requireThat(checks.some(c => c.name === name && c.totals?.length), `No final tests for ${name}.`);
    }
    const publish = createPr ? await publisher(repo, ado) : null;
    requireThat(branch === (publish?.name ?? `${family}-preview/${repo.runId}`) && state.ownerId === (publish?.id ?? null),
      'Graduation branch or ADO identity changed.');
    const path = join(dir, family === 'bug' ? `bug-${plan.bug.id}.patch` : `${family}-graduation.patch`);
    const evidence = join(dir, `${family}-verification.json`);
    writeFileSync(path, patch.text, { flag: 'wx' });
    writeFileSync(evidence, JSON.stringify(state, null, 2), { flag: 'wx' });
    assertCurrent(repo, state);
    const draft = await publish?.publish(sha, patch, plan, packages);
    if (draft) {
      repo.clean(branch, draft.head);
      repo.git('switch', 'main');
      repo.clean('main', sha);
    }
    const outcome = draft ? `Draft: ${draft.url}` : `Patch only. Review the uncommitted changes on ${branch}.`;
    return {
      pr_url: draft?.url ?? '',
      validation_results: { sha, branch, checks, paths: patch.paths, patchHash, omitted: state.omitted, head: draft?.head ?? sha,
        ...family === 'flight' && { flight: plan.flight, graduate_to: plan.direction },
        ...family === 'bug' && { bug: plan.bug.url, revision: plan.bug.rev, analysis: plan.analysis,
          before: plan.before, after: state.after, killSwitch: plan.killSwitch, browser: 'not performed' },
        history: history.map(r => ({ round: r.round, edits: r.edits.length, failures: r.failures.length,
          findings: r.findings.length, passThrough: r.passThrough })) },
      summary: family === 'flight' ? `${policy.flightSummary(plan)} ${outcome}` : outcome,
      patch: { path, mediaType: 'text/plain' },
      evidence: { path: evidence, mediaType: 'application/json' }
    };
  } catch (error) {
    throw new Error(`${error.message} Inspect ${branch}. No automatic cleanup or retry.`);
  }
}

if (import.meta.main) await runNode(finish);
