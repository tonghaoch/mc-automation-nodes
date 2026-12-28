import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scan } from './scan.mjs';
import { runNode } from './workspace.mjs';

export function detect(repo, { workspace, flight, create_pr: createPr }, dir = process.env.TMPDIR) {
  const candidates = scan(repo, workspace, flight, createPr);
  const path = join(dir, 'flight-scan.json');
  writeFileSync(path, JSON.stringify(candidates, null, 2), { flag: 'wx' });
  const { kind, id } = candidates.flight;
  return {
    candidates, evidence: { path, mediaType: 'application/json' },
    summary: `${kind} ${id}: ${candidates.targets.length} call(s) at ${workspace.sha}. Keep enabled behavior.`
  };
}

if (import.meta.main) await runNode(detect);
