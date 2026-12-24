import { readFileSync, writeFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';

// Factory ships only the selected node's folder, not the repository root.
for (const [source, destinations] of [
  ['sync-odsp-web/workspace.mjs', ['prepare-odsp-web-dependencies', 'detect-killswitches', 'graduate-killswitches']],
  ['detect-killswitches/scan.mjs', ['graduate-killswitches']]
]) {
  const content = readFileSync(`nodes/${source}`, 'utf8');
  for (const folder of destinations) {
    const path = `nodes/${folder}/${source.split('/')[1]}`;
    if (process.argv.includes('--check')) assert.equal(readFileSync(path, 'utf8'), content, `Run npm run build for ${path}`);
    else writeFileSync(path, content);
  }
}
