import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runNode } from './workspace.mjs';
import { scan } from './scan.mjs';

export function detect(repo, { workspace, alias }, dir = process.env.TMPDIR) {
  const candidates = scan(repo, workspace, alias);
  const path = join(dir, 'candidates.json');
  writeFileSync(path, JSON.stringify(candidates, null, 2), { flag: 'wx' });
  return {
    candidates, evidence: { path, mediaType: 'application/json' },
    summary: `${candidates.targets.length} candidate(s) for ${alias} at ${workspace.sha}.`
  };
}

if (import.meta.main) await runNode(detect);
