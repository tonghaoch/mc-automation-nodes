import { stripVTControlCharacters } from 'node:util';
import { command, requireThat, runNode } from './workspace.mjs';
import { flightPlan, identify, pathLimit, registry } from './scan.mjs';
import { contextLimit, digest, editable, handoff, inspect, inspectXKiller } from './patch.mjs';
import { applyPatch, filePatch } from './repair.mjs';
import { publisher } from './publish.mjs';

export function killerReport(output, id) {
  const text = stripVTControlCharacters(output);
  const failure = `Flight-Killer did not confirm FoR ${id}`;
  const problem = `${failure}. Check its headless ADO Code Search access and output.`;
  requireThat(!/Error:|unauthorized|authentication failed|Your PAT|enter your alias/i.test(text), problem);
  requireThat(!/Flight ID not found|No Flight found/i.test(text), `${failure}: No Flight found. Check the ID, Code Search and supported call forms.`);
  requireThat(!/only be graduated locally/i.test(text), `${failure}: protected Flight (local-only result).`);
  requireThat(!/Failed to run prettier/i.test(text), `${failure}: Prettier failed.`);
  const summary = [...text.matchAll(/Graduated (\d+) Flight\(s\) successfully\./g)];
  requireThat(summary.length === 1, problem);
  const end = text.indexOf('Running prettier...', summary[0].index);
  requireThat(end !== -1, problem);
  const rows = [];
  for (const line of text.slice(summary[0].index, end).split('\n')) {
    const cells = line.split(/[|\u2502]/).map(cell => cell.trim());
    if (cells.length !== 5 || cells[0] || cells[4]) continue;
    const [, number, name, file] = cells;
    if (/^\d+$/.test(number)) rows.push({ number, name, file });
    else if (!number && rows.length) {
      rows.at(-1).name += name;
      rows.at(-1).file += file;
    }
  }
  requireThat(rows.length && rows.length === Number(summary[0][1]) && rows.every(row => row.number === id), problem);
  return rows;
}

export function confirmKiller(rows, { flight: { id }, targets }) {
  // Flight-Killer prints one row per distinct function, with a representative file per ID.
  const names = new Set(targets.map(t => t.reportedName).filter(Boolean));
  if (!names.size) names.add('undefined');
  requireThat(rows.length === names.size && rows.every(row => names.delete(row.name) &&
    targets.some(t => [t.path, `../${t.path}`, `./${t.path}`].includes(row.file))),
  `Flight-Killer did not confirm FoR ${id}: reported names or paths differ from the patch.`);
}

function enableEcs(repo, state, dir) {
  const { workspace: { sha }, targets } = state.plan;
  let diff = '';
  for (const [path, sites] of Map.groupBy(targets, t => t.path)) {
    const text = repo.git('show', `${sha}:${path}`);
    let next = text;
    for (const site of sites.toReversed()) {
      requireThat(next.slice(site.start, site.end) === site.evidence, `ECS source mismatch in ${path}.`);
      next = next.slice(0, site.start) + 'true' + next.slice(site.end);
    }
    diff += filePatch(path, text, next);
    requireThat(Buffer.byteLength(diff) <= contextLimit, 'ECS source patch exceeds 12 MiB.');
  }
  applyPatch(repo, dir, diff, () => repo.clean(state.branch, sha));
}

export async function executeGraduation(repo, inputs, dir = process.env.TMPDIR, exec = command, ado) {
  const { workspace, flight: input, create_pr: createPr } = inputs;
  requireThat(typeof createPr === 'boolean', 'Expected an explicit Draft switch.');
  repo.verify(workspace);
  const { sha } = workspace;
  const flight = identify(input, JSON.parse(repo.git('show', `${sha}:${registry}`)));
  const ecs = flight.kind === 'ECS' ? flightPlan(repo, workspace, flight, createPr) : null;
  if (ecs) requireThat(ecs.targets.every(t => editable(t.path)), 'ECS call outside editable application sources.');
  const publish = createPr ? await publisher(repo, ado) : null;
  const branch = publish?.name ?? `flight-preview/${repo.runId}`;
  const commands = [];
  repo.verify(workspace);
  repo.git('switch', '-c', branch, sha);
  try {
    repo.clean(branch, sha);
    let plan = ecs;
    if (!ecs) {
      const rush = (...args) => {
        const label = `rush ${args.join(' ')}`;
        console.log(label);
        commands.push(label);
        return exec(repo.dir, 'rush', args, { label });
      };
      rush('build', '-t', '@msinternal/x-killer');
      repo.clean(branch, sha);
      const rows = killerReport(rush('flight-killer', '--id', flight.id), flight.id);
      const changed = repo.git('diff', '--name-only', '--no-renames', '-z', sha).split('\0').filter(Boolean);
      requireThat(changed.length && changed.length <= pathLimit && changed.every(path => editable(path) && /\.tsx?$/.test(path)),
        `Flight-Killer failed to produce a bounded TypeScript patch for FoR ${flight.id}.`);
      plan = flightPlan(repo, workspace, flight, createPr, changed);
      confirmKiller(rows, plan);
    }
    const state = { plan, scope: plan.scope, branch, createPr, ownerId: publish?.id ?? null, commands, phase: 'diagnose', round: 1, history: [] };
    if (ecs) enableEcs(repo, state, dir);
    const patch = ecs ? inspect(repo, state) : inspectXKiller(repo, state);
    state.patchHash = digest(patch.text);
    const summary = `${flight.kind} ${flight.id}: ${plan.targets.length} enabled call(s). Cleanup and validation pending.`;
    return { ...handoff(state, dir, summary), plan };
  } catch (error) {
    throw new Error(`${error.message} Inspect ${branch}. No automatic cleanup or retry.`);
  }
}

if (import.meta.main) await runNode(executeGraduation);
