import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';

function generated(path, content) {
  if (process.argv.includes('--check')) assert.equal(readFileSync(path, 'utf8'), content, `Run npm run build for ${path}`);
  else writeFileSync(path, content);
}

// Factory ships only the selected node's folder, not the repository root.
for (const [source, destinations] of [
  ['sync-odsp-web/workspace.mjs', ['prepare-odsp-web-dependencies', 'detect-killswitches', 'graduate-killswitches',
    'check-ks-graduation', 'publish-ks-graduation']],
  ['detect-killswitches/scan.mjs', ['graduate-killswitches', 'check-ks-graduation', 'publish-ks-graduation']],
  ['graduate-killswitches/patch.mjs', ['check-ks-graduation', 'publish-ks-graduation']],
  ['graduate-killswitches/publish.mjs', ['publish-ks-graduation']]
]) {
  const content = readFileSync(`nodes/${source}`, 'utf8');
  for (const folder of destinations) {
    const path = `nodes/${folder}/${source.split('/')[1]}`;
    generated(path, content);
  }
}

// Nested skill paths become encoded directory names that older Codespace Workers reject.
if (!process.argv.includes('--check')) mkdirSync('ks-analysis', { recursive: true });
generated('ks-analysis/SKILL.md', readFileSync('skills/ks-analysis/SKILL.md', 'utf8'));
