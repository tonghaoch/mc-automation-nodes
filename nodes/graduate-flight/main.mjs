import { isDeepStrictEqual, stripVTControlCharacters } from 'node:util';
import { command, requireThat, runNode } from './workspace.mjs';
import { scan } from './scan.mjs';
import { contextLimit, digest, editable, handoff, inspect, inspectXKiller } from './patch.mjs';
import { applyPatch, filePatch } from './repair.mjs';
import { publisher } from './publish.mjs';

export function confirmKiller(output, { flight: { id }, targets }) {
  const text = stripVTControlCharacters(output);
  const problem = `Flight-Killer did not confirm FoR ${id}. Check its headless ADO Code Search access and output.`;
  requireThat(!/Flight ID not found|No Flight found|only be graduated locally|Failed to run prettier|Error:|unauthorized|authentication failed|Your PAT|enter your alias/i.test(text), problem);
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
  // Flight-Killer prints one row per distinct function, with a representative file per ID.
  const names = new Set(targets.map(t => t.reportedName).filter(Boolean));
  if (!names.size) names.add('undefined');
  requireThat(rows.length === Number(summary[0][1]) && rows.length === names.size &&
    rows.every(row => row.number === id && names.delete(row.name) &&
      targets.some(t => [t.path, `../${t.path}`, `./${t.path}`].includes(row.file))), problem);
}

function enableEcs(repo, state, dir) {
  const { workspace: { sha }, targets } = state.approved;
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
  const { candidates, approved_targets: approved, create_pr: createPr } = inputs;
  requireThat(approved?.targets?.length && typeof createPr === 'boolean' && createPr === approved.createPr &&
    isDeepStrictEqual(candidates, approved), 'Require approval of the exact Flight scan and Draft choice.');
  const { workspace, flight, targets, scope } = approved;
  requireThat(isDeepStrictEqual(scan(repo, workspace, flight.id, createPr), approved), 'Approved Flight differs from the current scan.');
  requireThat(targets.every(t => editable(t.path)), 'Flight call outside editable application sources.');
  const publish = createPr ? await publisher(repo, ado) : null;
  const branch = publish?.name ?? `flight-preview/${repo.runId}`;
  const state = { approved, scope, branch, createPr, ownerId: publish?.id ?? null, commands: [], phase: 'diagnose', round: 1, history: [] };
  const { sha } = workspace;
  repo.verify(workspace);
  repo.git('switch', '-c', branch, sha);
  try {
    repo.clean(branch, sha);
    let patch;
    if (flight.kind === 'FoR') {
      const rush = (...args) => {
        const label = `rush ${args.join(' ')}`;
        console.log(label);
        state.commands.push(label);
        return exec(repo.dir, 'rush', args, { label });
      };
      rush('build', '-t', '@msinternal/x-killer');
      repo.clean(branch, sha);
      confirmKiller(rush('flight-killer', '--id', flight.id), approved);
      patch = inspectXKiller(repo, state);
    } else {
      enableEcs(repo, state, dir);
      patch = inspect(repo, state);
    }
    state.patchHash = digest(patch.text);
    return handoff(state, dir, `${flight.kind} ${flight.id}: ${targets.length} enabled call(s). Cleanup and validation pending.`);
  } catch (error) {
    throw new Error(`${error.message} Inspect ${branch}. No automatic cleanup or retry.`);
  }
}

if (import.meta.main) await runNode(executeGraduation);
