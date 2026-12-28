import { createHash } from 'node:crypto';
import { requireThat } from './workspace.mjs';

export const registry = 'odsp-common/ecs-flight/src/EcsClientFlights.json';
const experiments = 'odsp-common/ecs-flight/src/EcsClientExperiments.json';

export function identify(input, manifest) {
  requireThat(typeof input === 'string' && input.trim() && input.length <= 256 && !/[\x00-\x1f,;]/.test(input),
    'Enter one FoR ExpFeature number or exact ECS flight name.');
  const id = input.trim();
  requireThat(manifest && typeof manifest === 'object' && !Array.isArray(manifest), 'Invalid ECS client flight manifest.');
  const registered = Object.hasOwn(manifest, id);
  if (/^\d+$/.test(id)) {
    requireThat(!registered, 'Ambiguous numeric ECS name and FoR number.');
    requireThat(!id.startsWith('0') && Number.isSafeInteger(Number(id)), 'Expected a positive FoR number without leading zeros.');
    return { kind: 'FoR', id };
  }
  requireThat(!id.startsWith('-') && !id.includes('://') && !/^\d+ +\d+/.test(id),
    'Enter one exact ECS key, not a URL or a list.');
  requireThat(!registered || (Number.isSafeInteger(manifest[id]) && manifest[id] >= 0), 'Invalid ECS manifest entry.');
  return { kind: 'ECS', id, registered, ...registered && { index: manifest[id] } };
}

export function bindRequest(repo, { workspace, flight: input, graduate_to: direction, create_pr: createPr }) {
  requireThat(direction === 'ON' || direction === 'OFF', 'Choose ON or OFF in Graduate to before running.');
  requireThat(typeof createPr === 'boolean', 'Expected an explicit Draft switch.');
  repo.verify(workspace);
  const { sha, repository, codespace, runId } = workspace;
  const flight = identify(input, JSON.parse(repo.git('show', `${sha}:${registry}`)));
  if (flight.kind === 'ECS') {
    const variants = JSON.parse(repo.git('show', `${sha}:${experiments}`));
    requireThat(!Object.hasOwn(variants, flight.id), 'ECS experiment keys are not boolean Flights. Specify the intended variant separately.');
  }
  const id = createHash('sha256').update(JSON.stringify([repository, codespace, runId, sha, flight, direction, createPr])).digest('hex');
  return { id, workspace, flight, direction, createPr };
}
