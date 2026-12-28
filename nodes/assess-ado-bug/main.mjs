import { verifyBug } from './ado.mjs';
import { prepare } from './prepare.mjs';
import { editable, handoff, readJson } from './patch.mjs';
import { snapshot } from './repair.mjs';
import { productSource } from './policy.mjs';
import { command, projectsAt, requireThat, runNode } from './workspace.mjs';

const short = value => typeof value === 'string' && value.trim() && value.length <= 1600;

export async function assess(repo, { record, response }, dir = process.env.TMPDIR, exec = command, ado) {
  const { workspace, bug } = record;
  repo.verify(workspace);
  const result = readJson(response, 64 * 1024);
  requireThat(record.id && result.id === record.id, 'Investigation belongs to another Bug or run.');
  function pause(decision, reason, next) {
    requireThat(short(reason) && short(next), 'A paused investigation needs a reason and next step.');
    const report = { bug: bug.url, revision: bug.rev, sha: workspace.sha, decision, reason, next };
    return handoff({ phase: 'paused', plan: record, report }, dir, `${decision}: ${reason}`);
  }
  if (['OUT_OF_SCOPE', 'INSUFFICIENT_EVIDENCE'].includes(result.decision)) {
    return pause(result.decision, result.reason, result.next);
  }
  requireThat(result.decision === 'IN_SCOPE', 'Unknown investigation decision.');
  const { expected, actual, rootCause, evidence, reproduction } = result;
  if (![expected, actual, rootCause, reproduction].every(short) || expected.trim() === actual.trim() ||
      !Array.isArray(evidence) || !evidence.length || evidence.length > 12) {
    return pause('INSUFFICIENT_EVIDENCE', 'The expected behavior, failure or bounded source evidence is missing.',
      'Clarify the repro steps and identify the affected ODSP-Web code.');
  }
  const sources = new Map();
  for (const hit of evidence) {
    if (!productSource(hit?.path) || !editable(hit.path) || !Number.isSafeInteger(hit.line) || hit.line < 1 || !short(hit.excerpt)) {
      return pause('INSUFFICIENT_EVIDENCE', 'The investigation did not identify a supported source line.',
        'Check the product file, line and exact excerpt.');
    }
    if (!sources.has(hit.path)) {
      const spec = `${workspace.sha}:${hit.path}`;
      if (!repo.git('ls-tree', workspace.sha, '--', hit.path).startsWith('100644 blob ')) {
        return pause('INSUFFICIENT_EVIDENCE', `Missing source: ${hit.path}.`, 'Check the pinned ODSP-Web revision.');
      }
      const text = repo.git('show', spec);
      requireThat(Buffer.byteLength(text) <= 2 * 1024 * 1024, `Source too large: ${hit.path}.`);
      sources.set(hit.path, text.split('\n'));
    }
    if (!sources.get(hit.path)[hit.line - 1]?.includes(hit.excerpt)) {
      return pause('INSUFFICIENT_EVIDENCE', `No matching excerpt at ${hit.path}:${hit.line}.`,
        'Reconcile the investigation with the synchronized commit.');
    }
  }
  await verifyBug(bug, ado);
  prepare(repo, { workspace }, exec);
  const paths = [...sources.keys()];
  const projectOf = projectsAt(repo, workspace.sha);
  const scope = [...new Set(paths.map(path => projectOf(path).projectFolder))];
  if (scope.length > 3) return pause('INSUFFICIENT_EVIDENCE', 'The proposed repair spans more than three packages.',
    'Narrow the Bug or investigate cross-package dependencies manually.');
  const plan = { ...record, paths, scope, analysis: { expected, actual, rootCause, reproduction,
    evidence: evidence.map(({ path, line, excerpt }) => ({ path, line, excerpt })) } };
  const report = { bug: bug.url, decision: 'IN_SCOPE', reason: rootCause };
  const state = { plan, scope, phase: 'test', report, failures: [] };
  snapshot(repo, state, { text: '', paths, projectOf });
  repo.verify(workspace);
  return handoff(state, dir, `Bug ${bug.id}: ${paths.length} source files, ${scope.length} packages. Reproduction required.`);
}

if (import.meta.main) await runNode(assess);
