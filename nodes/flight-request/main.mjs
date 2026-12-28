import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bindRequest } from './request.mjs';
import { runNode } from './workspace.mjs';

export function requestFlight(repo, inputs, dir = process.env.TMPDIR) {
  const request = bindRequest(repo, inputs);
  const { flight, direction, workspace: { repository, sha } } = request;
  const path = join(dir, 'flight-request.json');
  writeFileSync(path, JSON.stringify(request), { flag: 'wx' });
  const warning = flight.registered === false ? ' Key absent from ECS manifest. Confirm the exact boolean source.' : '';
  return { request, code: { repository, sha }, files: { path, mediaType: 'application/json' },
    summary: `${flight.kind} ${flight.id}: keep ${direction}.${warning}` };
}

if (import.meta.main) await runNode(requestFlight);
