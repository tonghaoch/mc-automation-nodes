import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';

function generated(path, content) {
  if (process.argv.includes('--check')) assert.equal(readFileSync(path, 'utf8'), content, `Run npm run build for ${path}`);
  else writeFileSync(path, content);
}

// Factory ships only the selected node's folder, not the repository root.
const ks = ['check-ks-graduation', 'publish-ks-graduation'];
const flight = ['check-flight-graduation', 'publish-flight-graduation'];
for (const [source, destinations] of [
  ['sync-odsp-web/workspace.mjs', ['prepare-odsp-web-dependencies', 'detect-killswitches', 'graduate-killswitches',
    'detect-flight', 'graduate-flight', ...ks, ...flight]],
  ['detect-killswitches/scan.mjs', ['graduate-killswitches']],
  ['detect-flight/scan.mjs', ['graduate-flight', ...flight]],
  ['graduate-killswitches/policy.mjs', ks],
  ['graduate-flight/policy.mjs', flight],
  ['graduate-killswitches/patch.mjs', ['graduate-flight', ...ks, ...flight]],
  ['graduate-killswitches/publish.mjs', ['publish-ks-graduation', 'graduate-flight', 'publish-flight-graduation']],
  ['check-ks-graduation/repair.mjs', ['graduate-flight', 'check-flight-graduation']],
  ['check-ks-graduation/test-evidence.mjs', ['check-flight-graduation']],
  ['check-ks-graduation/read-junit.py', ['check-flight-graduation']],
  ['check-ks-graduation/main.mjs', ['check-flight-graduation']],
  ['publish-ks-graduation/main.mjs', ['publish-flight-graduation']]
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

const flightTypes = {
  McDetectKillSwitches: 'McDetectFlight',
  McExecuteKillSwitches: 'McExecuteFlight',
  McCheckKsGraduation: 'McCheckFlightGraduation',
  McPublishKsGraduation: 'McPublishFlightGraduation'
};

for (const [suffix, id] of [['', '2a5097fa-6141-4ac4-a862-4446a4271578'], ['-inline', '7c806509-2162-4b00-a3a6-8568257448d9']]) {
  const graph = JSON.parse(readFileSync(`example_workflows/killswitch-graduation${suffix}.json`));
  graph.id = id;
  graph.revision = 1;
  const node = id => graph.nodes.find(n => n.id === id);
  for (const n of graph.nodes) {
    if (n.properties.aux_id) {
      n.properties.ver = 'v0.0.7';
      n.type = flightTypes[n.type] ?? n.type;
      n.properties['Node name for S&R'] = n.type;
    }
    if (n.type === 'FactoryAgent') n.widgets_values[0] = n.widgets_values[0].replaceAll('ks-', 'flight-');
  }
  const detect = node(3);
  detect.title = 'Flight: FoR number or ECS name';
  detect.size = [340, 200];
  detect.inputs[2] = { name: 'flight', type: 'STRING', link: null, widget: { name: 'flight' } };
  detect.inputs.push({ name: 'create_pr', type: 'BOOLEAN', link: ++graph.last_link_id, widget: { name: 'create_pr' } });
  detect.widgets_values = ['', false];
  node(7).pos = [360, -120];
  node(7).outputs[0].links.push(graph.last_link_id);
  graph.links.push([graph.last_link_id, 7, 0, 3, 3, 'BOOLEAN']);
  node(4).title = 'Flight analysis rules';
  for (const [id, skill] of [[4, 'flight-analysis'], [15, 'flight-cleanup-and-repair'], [16, 'flight-review']]) {
    node(id).widgets_values = [suffix ? readFileSync(`${skill}/SKILL.md`, 'utf8') : `${detect.properties.aux_id}/${skill}`];
  }
  const question = node(8);
  question.inputs[2].link = ++graph.last_link_id;
  question.inputs.splice(3, 0, { name: 'values.d', type: '*', link: null });
  detect.outputs[2].links.push(graph.last_link_id);
  graph.links.push([graph.last_link_id, 3, 2, 8, 2, 'STRING']);
  question.widgets_values = ['{c}\nPublish ADO draft: {a}. Approve this exact Flight and scoped cleanup? ' +
    'FoR runs Flight-Killer once. ECS replaces the approved calls with true. ' +
    'Agents receive source snapshots and diagnostics for up to three repair/review rounds. ' +
    'True commits and pushes the verified patch for a draft. False leaves local edits. ' +
    'Verify rollout readiness separately. Cancel if uncertain; notes cannot change the target.\n\nAdvisory report:\n{b}'];
  node(9).title = 'Approve the exact Flight';
  node(10).title = 'Graduate approved Flight';
  const text = JSON.stringify(graph, null, 2) + '\n';
  assert.ok(Buffer.byteLength(text) <= 65536, 'Flight workflow exceeds 64 KiB');
  generated(`example_workflows/flight-graduation${suffix}.json`, text);
}
