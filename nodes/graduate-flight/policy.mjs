import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { analyze } from './scan.mjs';
import { parser, requireThat } from './workspace.mjs';

export const family = 'flight';

export function checkSource(repo, { flight, targets }, path, old, next) {
  requireThat(!path.startsWith('odsp-common/ecs-flight/'), `Protected ECS infrastructure: ${path}.`);
  if (!/\.tsx?$/.test(path)) return;
  const ts = parser(repo.dir);
  const before = analyze(ts, path, old, flight);
  const after = analyze(ts, path, next, flight);
  requireThat(!after.targets.length, `Incomplete ${flight.kind} removal: ${flight.id} remains in ${path}.`);
  requireThat(isDeepStrictEqual(before.controls, after.controls), `Unapproved control change in ${path}.`);
  for (const target of targets) {
    if (target.path !== path || !target.slot || !after.results.has(target.slot)) continue;
    requireThat(after.results.get(target.slot) === target.enabledResult,
      `Contradicts enabled behavior for ${target.slot} in ${path}.`);
  }
}

export function checkTargets(repo, state, paths) {
  const { workspace, flight, targets, scope, createPr } = state.approved;
  requireThat(createPr === state.createPr && isDeepStrictEqual(scope, state.scope), 'Flight scope or Draft choice changed.');
  requireThat(targets.every(t => paths.includes(t.path)), `Incomplete ${flight.kind} removal: ${flight.id}.`);
  for (const path of paths) {
    requireThat(state.patchHash || state.approved.paths.includes(path), `Change outside approved Flight references: ${path}.`);
    if (!/\.tsx?$/.test(path)) continue;
    const file = join(repo.dir, path);
    checkSource(repo, state.approved, path, repo.git('show', `${workspace.sha}:${path}`),
      existsSync(file) ? readFileSync(file, 'utf8') : '');
  }
}

export function describe({ flight: { kind, id }, targets }) {
  return {
    title: `Graduation: ODSP-Web ${kind} Flight ${id}`,
    lines: [`Keep enabled behavior for ${kind} ${id} (${targets.length} call(s)).`, 'Source cleanup only. Rollout readiness was not checked.']
  };
}
