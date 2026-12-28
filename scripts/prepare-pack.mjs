import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import { dirname } from 'node:path';
import { buildBugWorkflows } from './bug-workflows.mjs';

function generated(path, content) {
  if (process.argv.includes('--check')) assert.equal(readFileSync(path, 'utf8'), content, `Run npm run build for ${path}`);
  else {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
}

// Factory ships only the selected node's folder, not the repository root.
const ks = ['check-ks-graduation', 'publish-ks-graduation'];
const flight = ['check-flight-graduation', 'publish-flight-graduation'];
const bug = ['assess-ado-bug', 'reproduce-ado-bug', 'check-ado-bug', 'publish-ado-bug'];
for (const [source, destinations, filename] of [
  ['sync-odsp-web/workspace.mjs', ['prepare-odsp-web-dependencies', 'detect-killswitches', 'graduate-killswitches',
    'flight-request', 'graduate-flight', ...ks, ...flight, 'load-ado-bug', ...bug]],
  ['flight-request/request.mjs', ['graduate-flight']],
  ['detect-killswitches/scan.mjs', ['graduate-killswitches']],
  ['graduate-flight/scan.mjs', flight],
  ['graduate-flight/bindings.mjs', flight],
  ['graduate-flight/wrappers.mjs', flight],
  ['graduate-killswitches/policy.mjs', ks],
  ['graduate-flight/policy.mjs', flight],
  ['graduate-killswitches/patch.mjs', ['graduate-flight', ...ks, ...flight, ...bug]],
  ['graduate-killswitches/publish.mjs', ['publish-ks-graduation', 'graduate-flight', 'publish-flight-graduation', 'publish-ado-bug']],
  ['check-ks-graduation/repair.mjs', ['graduate-flight', 'check-flight-graduation', 'assess-ado-bug', 'reproduce-ado-bug', 'check-ado-bug']],
  ['check-ks-graduation/test-evidence.mjs', ['check-flight-graduation', ...bug]],
  ['check-ks-graduation/read-junit.py', ['check-flight-graduation', 'check-ado-bug']],
  ['check-ks-graduation/main.mjs', ['check-flight-graduation', 'check-ado-bug']],
  ['publish-ks-graduation/main.mjs', ['publish-flight-graduation', 'publish-ado-bug']],
  ['load-ado-bug/ado.mjs', bug],
  ['prepare-odsp-web-dependencies/main.mjs', ['assess-ado-bug'], 'prepare.mjs'],
  ['check-ado-bug/policy.mjs', bug.filter(name => name !== 'check-ado-bug')],
  ['check-ado-bug/regression.mjs', bug.filter(name => name !== 'check-ado-bug')],
  ['check-ado-bug/read-regression.py', ['reproduce-ado-bug']]
]) {
  const content = readFileSync(`nodes/${source}`, 'utf8');
  for (const folder of destinations) {
    const path = `nodes/${folder}/${filename ?? source.split('/')[1]}`;
    generated(path, content);
  }
}

// Nested skill paths become encoded directory names that older Codespace Workers reject.
if (!process.argv.includes('--check')) mkdirSync('ks-analysis', { recursive: true });
generated('ks-analysis/SKILL.md', readFileSync('skills/ks-analysis/SKILL.md', 'utf8'));

const flightTypes = {
  McDetectKillSwitches: 'McFlightRequest',
  McExecuteKillSwitches: 'McExecuteFlight',
  McCheckKsGraduation: 'McCheckFlightGraduation',
  McPublishKsGraduation: 'McPublishFlightGraduation'
};

for (const [suffix, id] of [['', '2a5097fa-6141-4ac4-a862-4446a4271578'], ['-inline', '7c806509-2162-4b00-a3a6-8568257448d9']]) {
  const graph = JSON.parse(readFileSync(`example_workflows/killswitch-graduation${suffix}.json`));
  graph.id = id;
  graph.revision = 4;
  const preflight = new Set([6, 8, 9]);
  graph.nodes = graph.nodes.filter(n => !preflight.has(n.id));
  graph.links = graph.links.filter(([id, from, , to]) => id !== 63 && !preflight.has(from) && !preflight.has(to));
  const node = id => graph.nodes.find(n => n.id === id);
  const request = node(3);
  request.title = 'Graduate Flight: FoR number or ECS key';
  request.pos = [770, 60];
  request.size = [390, 250];
  const definition = JSON.parse(readFileSync('nodes/flight-request/node.json'));
  const widgets = Object.values(definition.inputs).filter(port => port.default !== undefined);
  request.inputs.splice(2, 1, ...widgets.map(({ name, type }) =>
    ({ name, type, link: name === 'create_pr' ? 71 : null, widget: { name } })));
  request.widgets_values = widgets.map(input => input.default);
  request.outputs = definition.outputs.map(({ name, type }) => ({ name, type }));
  node(4).title = 'Local Flight search and graduation rules';
  node(4).pos = [770, 430];
  const agent = node(5);
  agent.title = 'Search local code and graduate Flight';
  agent.pos = [1210, 40];
  agent.inputs.find(input => input.name === 'code').link = 70;
  agent.widgets_values[0] = 'Use flight-graduate on flight-request.json and the pinned code checkout. Return one proposal in new_files. Never skip, publish or change rollout.';
  const execute = node(10);
  execute.title = 'Verify and prepare Flight edits';
  node(17).title = 'Prepare cleanup and diagnostics';
  execute.inputs.splice(1, 2, { name: 'request', type: '*', link: 12 }, { name: 'response', type: 'FILE', link: 13 });
  execute.outputs.push({ name: 'plan', type: '*', links: [] });
  node(31).inputs.splice(2, 2, { name: 'plan', type: '*', link: 63 });
  graph.links.find(link => link[0] === 4)[2] = 2;
  graph.links.push([13, 5, 1, 10, 2, 'FILE'], [63, 10, 2, 31, 2, '*'],
    [70, 3, 1, 5, 1, 'REPOSITORY'], [71, 7, 0, 3, 4, 'BOOLEAN']);
  graph.last_link_id = 71;
  node(7).title = 'Publish verified ADO draft';
  node(7).pos = [770, -140];
  for (const [order, n] of graph.nodes.entries()) {
    n.order = order;
    if (n.pos[0] >= 2530) n.pos[0] -= 890;
    for (const output of n.outputs) output.links = [];
    if (n.properties.aux_id) {
      n.properties.ver = 'v0.0.11';
      n.type = flightTypes[n.type] ?? n.type;
      n.properties['Node name for S&R'] = n.type;
    }
    if (n.type === 'FactoryAgent') n.widgets_values[0] = n.widgets_values[0].replaceAll('ks-', 'flight-');
  }
  for (const link of graph.links) {
    const [id, from, output, to] = link;
    node(from).outputs[output].links.push(id);
    link[4] = node(to).inputs.findIndex(input => input.link === id);
    assert.ok(link[4] >= 0, `Missing input for link ${id}`);
  }
  for (const [id, skill] of [[4, 'flight-graduate'], [15, 'flight-cleanup-and-repair'], [16, 'flight-review']]) {
    node(id).widgets_values = [suffix ? readFileSync(`${skill}/SKILL.md`, 'utf8') : `${execute.properties.aux_id}/${skill}`];
  }
  const text = JSON.stringify(graph, null, 2) + '\n';
  assert.ok(Buffer.byteLength(text) <= 65536, 'Flight workflow exceeds 64 KiB');
  generated(`example_workflows/flight-graduation${suffix}.json`, text);
}

buildBugWorkflows(generated);
