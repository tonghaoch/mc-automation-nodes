import { isDeepStrictEqual, stripVTControlCharacters } from 'node:util';
import { command, requireThat, runNode } from './workspace.mjs';
import { scan } from './scan.mjs';
import { digest, handoff, inspect, projectsAt } from './patch.mjs';
import { publisher } from './publish.mjs';

export async function executeGraduation(repo, inputs, dir = process.env.TMPDIR, exec = command, ado) {
  const { candidates, approved_targets: approved, create_pr: createPr } = inputs;
  requireThat(typeof createPr === 'boolean' && candidates?.targets?.length &&
    isDeepStrictEqual(candidates, approved), 'Require approval of the exact, nonempty scan.');
  const { workspace, alias, targets } = approved;
  requireThat(isDeepStrictEqual(scan(repo, workspace, alias), approved), 'Approved targets differ from the current scan.');
  const { sha } = workspace;
  const projectOf = projectsAt(repo, sha);
  const groups = Map.groupBy(targets, t => projectOf(t.path).packageName);
  const publish = createPr ? await publisher(repo, ado) : null;
  const branch = publish?.name ?? `ks-preview/${repo.runId}`;
  const commands = [];
  function rush(...args) {
    const label = `rush ${args.join(' ')}`;
    console.log(label);
    const output = exec(repo.dir, 'rush', args, { label });
    commands.push(label);
    return stripVTControlCharacters(output);
  }
  repo.verify(workspace);
  repo.git('switch', '-c', branch, sha);
  try {
    repo.clean(branch, sha);
    rush('build', '-t', '@msinternal/x-killer');
    repo.clean(branch, sha);
    for (const [project, group] of groups) {
      const ids = group.map(t => t.guid);
      const output = rush('ks-killer', '--id', ids.join(','), '-p', project);
      const reported = [...output.matchAll(/Test-GridKillSwitch -KillSwitchId "([\da-f-]+)" -Global/gi)]
        .map(match => match[1].toLowerCase());
      requireThat(isDeepStrictEqual(reported.sort(), ids.sort()), `X-Killer did not confirm every approved GUID for ${project}.`);
    }
    const state = { approved, branch, createPr, ownerId: publish?.id ?? null, commands, phase: 'diagnose', round: 1, history: [] };
    const patch = inspect(repo, state);
    requireThat(patch.paths.every(path => /\.tsx?$/.test(path)), 'Unexpected non-TypeScript X-Killer change.');
    state.scope = [...patch.projects.values()];
    state.patchHash = digest(patch.text);
    return handoff(state, dir, `X-Killer removed ${targets.length} approved switch(es). Validation pending.`);
  } catch (error) {
    throw new Error(`${error.message} Inspect ${branch}. No automatic cleanup or retry.`);
  }
}

if (import.meta.main) await runNode(executeGraduation);
