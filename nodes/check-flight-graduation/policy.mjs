import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { controlFacts, pathLimit, remainingHolder, selectedSource } from './scan.mjs';
import { parser, requireThat } from './workspace.mjs';

export const family = 'flight';

export function checkRepairPaths(repo, state, changes) {
  const paths = new Set([...state.paths, ...changes.keys()]);
  if (paths.size <= pathLimit) return;
  for (const [path, next] of changes) {
    if (next !== null && state.paths.includes(path) && next === repo.git('show', `${state.plan.workspace.sha}:${path}`)) {
      paths.delete(path);
    }
  }
  requireThat(paths.size <= pathLimit, `Flight patch exceeds ${pathLimit} changed paths.`);
}

export function checkSource(repo, plan, path, old, next) {
  requireThat(!path.startsWith('odsp-common/ecs-flight/'), `Protected ECS infrastructure: ${path}.`);
  if (!/\.tsx?$/.test(path)) return;
  const ts = parser(repo.dir);
  const { direction, targets } = plan;
  const before = controlFacts(ts, path, old, plan);
  const after = controlFacts(ts, path, next, plan);
  requireThat(after.references <= before.references && isDeepStrictEqual(before.controls, after.controls),
    `Unapproved control change in ${path}.`);
  for (const target of targets) {
    if (target.path !== path || !target.slot || !after.results.has(target.slot)) continue;
    requireThat(after.results.get(target.slot) === ((direction === 'ON') !== target.inverted),
      `Contradicts ${direction} behavior for ${target.slot} in ${path}.`);
  }
}

export function remainingDeclarations(repo, { flight, holders }) {
  const failures = [];
  for (const path of holders) {
    const file = join(repo.dir, path);
    if (!existsSync(file)) continue;
    const at = remainingHolder(parser(repo.dir), path, readFileSync(file, 'utf8'), flight);
    if (at) failures.push({ label: `Flight declaration in ${path}`, diagnostic: `${at}: remove the resolved ${flight.kind} ${flight.id} declaration and repair its consumers.` });
  }
  return failures;
}

export function checkTargets(repo, state, paths) {
  const { workspace, flight, targets, scope, createPr } = state.plan;
  requireThat(paths.length <= pathLimit, `Flight patch exceeds ${pathLimit} changed paths.`);
  requireThat(createPr === state.createPr && isDeepStrictEqual(scope, state.scope), 'Flight scope or Draft choice changed.');
  requireThat(targets.every(t => paths.includes(t.path)), `Incomplete ${flight.kind} removal: ${flight.id}.`);
  for (const path of paths) {
    requireThat(state.patchHash || state.plan.paths.includes(path), `Change outside Flight references: ${path}.`);
    if (!/\.tsx?$/.test(path)) continue;
    const file = join(repo.dir, path);
    const before = repo.git('show', `${workspace.sha}:${path}`);
    const after = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const selected = selectedSource(state.plan, path, before);
    if (!state.patchHash) requireThat(after === selected, `Unexpected initial Flight change: ${path}.`);
    checkSource(repo, state.plan, path, selected, after);
  }
}

export function flightSummary({ flight: { kind, id, registered }, direction, targets }) {
  const warning = registered === false ? ' ECS key absent from manifest, confirmed from source.' : '';
  return `${kind} ${id}: keep ${direction} (${targets.length} sites).${warning}`;
}

export function describe({ flight: { kind, id, registered }, direction, targets }) {
  return {
    title: `Graduation: ODSP-Web ${kind} Flight ${id} ${direction}`,
    lines: [`Keep ${direction === 'ON' ? 'enabled' : 'disabled'} behavior for ${kind} ${id} (${targets.length} sites).`,
      ...registered === false ? ['ECS key not listed in the client manifest. Confirmed from source.'] : [],
      'Source cleanup only. Rollout readiness was not checked.']
  };
}
