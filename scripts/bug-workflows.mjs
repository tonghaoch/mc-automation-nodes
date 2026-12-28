import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';

const json = path => JSON.parse(readFileSync(path, 'utf8'));
const definitions = new Map();
const input = (name, type, settings) => ({ name, type, ...settings });
const file = name => input(name, 'FILE');
const record = name => input(name, '*');
const combo = (name, ...options) => input(name, 'COMBO', { options, default: options[0] });
const draft = input('create_pr', 'BOOLEAN', { default: false });
const summary = input('summary', 'STRING');
const context = file('context');
const response = file('response');
const plan = record('plan');
const binding = record('record');
const codespace = input('codespace', 'CODESPACE');

function define(folder, name, display_name, description, inputs, outputs, minutes, signIn = false) {
  const gate = name === 'McBugRoute';
  const definition = {
    name, display_name, description, category: 'ODSP/Web', python_module: 'custom_nodes.mc_odsp_automation_nodes',
    output_node: false, inputs: Object.fromEntries([codespace, ...inputs].map(port => [port.name, port])),
    outputs: outputs.map((port, index) => ({ index, ...port, is_list: false })),
    hidden: { factory: {
      kind: 'program', effects: gate || name === 'McLoadAdoBug' ? 'reads' : 'writes', minutes,
      ...signIn && { signIns: ['azure-cli'] }, ...gate && { maySkip: true },
      command: [...gate ? [] : ['flock', '-n', '-E', '75', '/workspaces/odsp-web/.git'], 'node', 'main.mjs']
    } }
  };
  definitions.set(name, { folder, definition });
}

define('load-ado-bug', 'McLoadAdoBug', 'Load ADO Bug',
  'Read one onedrive ADO Bug using your Codespace identity. Share the scoped text and supported images with the investigation Agent.',
  [record('workspace'), input('bug_url', 'STRING', { default: '', tooltip: 'https://dev.azure.com/onedrive/<project>/_workitems/edit/<id>' }), draft],
  [binding, input('code', 'REPOSITORY'), file('files'), summary], 10, true);
define('assess-ado-bug', 'McAssessBug', 'Check investigation',
  'Check the Bug revision and source evidence. Prepare only an in-scope ODSP-Web investigation.',
  [binding, response], [context, summary], 180, true);
define('route-ado-bug', 'McBugRoute', 'Route Bug result',
  'Only one branch proceeds. Acknowledging an exception cannot authorize a fix.',
  [context, combo('route', 'continue', 'pause')], [context, record('report'), summary], 5);
define('reproduce-ado-bug', 'McReproduceBug', 'Verify BEFORE',
  'Run only the proposed regression on unchanged product code. Require the named expected and received mismatch.',
  [context, response], [context, plan, summary], 180);
define('check-ado-bug', 'McCheckBugFix', 'Check Bug fix',
  'Apply scoped edits, validate the identical regression, record independent findings or verify the final candidate.',
  [context, combo('step', 'apply', 'review', 'final'), { ...response, isOptional: true }], [context, summary], 360);
define('publish-ado-bug', 'McPublishBugFix', 'Deliver verified Bug fix',
  'Recheck the Bug revision and patch. Leave local edits or publish one explicitly enabled ADO draft.',
  [context, plan, binding, draft], [input('pr_url', 'STRING'), record('validation_results'), summary, file('patch'), file('evidence')], 30, true);

function workflow(suffix, id) {
  const base = json(`example_workflows/killswitch-graduation${suffix}.json`);
  const graph = { ...base, id, revision: 1, nodes: [], links: [], last_node_id: 0, last_link_id: 0 };
  function add(node, title, x, y, widgets = node.widgets_values) {
    const result = { ...node, id: ++graph.last_node_id, order: graph.nodes.length, title, pos: [x, y], widgets_values: widgets };
    for (const port of result.inputs) port.link = null;
    for (const port of result.outputs) port.links = [];
    if (result.properties.aux_id) result.properties.ver = 'v0.0.9';
    graph.nodes.push(result);
    return result;
  }
  const copy = (id, ...args) => add(structuredClone(base.nodes.find(n => n.id === id)), ...args);
  function connect(from, output, to, input) {
    const slot = from.outputs.findIndex(p => p.name === output);
    const target = to.inputs.findIndex(p => p.name === input);
    assert.ok(slot >= 0 && target >= 0 && to.inputs[target].link === null, `${from.type}.${output} -> ${to.type}.${input}`);
    const id = ++graph.last_link_id;
    graph.links.push([id, from.id, slot, to.id, target, from.outputs[slot].type]);
    from.outputs[slot].links.push(id);
    to.inputs[target].link = id;
  }
  const space = copy(1, 'Load ODSP-Web Codespace', 0, 0);
  const sync = copy(2, 'Sync existing main', 420, 50);
  connect(space, 'CODESPACE', sync, 'codespace');
  const publish = copy(7, 'Publish verified ADO draft', 420, -200, [false]);
  function program(type, title, x, y, widgets = []) {
    const { definition } = definitions.get(type);
    const inputs = Object.values(definition.inputs).map(({ name, type, default: value }) =>
      ({ name, type, link: null, ...value !== undefined && { widget: { name } } }));
    const node = add({ type, flags: {}, mode: 0, size: [350, 230],
      properties: { aux_id: 'tonghaoch/mc-automation-nodes', 'Node name for S&R': type },
      inputs, outputs: definition.outputs.map(({ name, type }) => ({ name, type })) }, title, x, y, widgets);
    connect(space, 'CODESPACE', node, 'codespace');
    return node;
  }
  const skills = new Map();
  function agent(title, skill, source, x, y, investigation = false) {
    if (!skills.has(skill)) {
      const value = suffix ? readFileSync(`${skill}/SKILL.md`, 'utf8') : `tonghaoch/mc-automation-nodes/${skill}`;
      skills.set(skill, copy(15, skill, x, y - 420, [value]));
    }
    const prompt = `Use ${skill} on the supplied files. Return exactly one application/json file in new_files, not a skip. Never publish.`;
    const node = copy(18, title, x, y, [prompt, false, 'gpt-6.3-astra', 'medium']);
    connect(space, 'CODESPACE', node, 'codespace');
    connect(skills.get(skill), 'SKILLS', node, 'skills');
    connect(source, investigation ? 'files' : 'context', node, 'files');
    if (investigation) connect(source, 'code', node, 'code');
    return node;
  }
  function preview(source, output, title, x, y) {
    connect(source, output, copy(11, title, x, y), 'source');
  }
  function split(source, title, x) {
    const next = program('McBugRoute', `Continue: ${title}`, x, 80, ['continue']);
    const pause = program('McBugRoute', `Pause: ${title}`, x, 620, ['pause']);
    for (const node of [next, pause]) connect(source, 'context', node, 'context');
    const ack = copy(9, 'Acknowledge only. No fix will run.', x + 425, 620);
    connect(pause, 'report', ack, 'item');
    connect(pause, 'summary', ack, 'question');
    preview(ack, 'item', `${title}: stopped without a fix`, x + 850, 620);
    return next;
  }
  const load = program('McLoadAdoBug', 'ADO Bug URL', 840, 80, ['', false]);
  connect(sync, 'workspace', load, 'workspace');
  connect(publish, 'BOOLEAN', load, 'create_pr');
  const investigation = agent('Investigate ODSP-Web ownership', 'bug-investigation', load, 1260, 0, true);
  const assess = program('McAssessBug', 'Check source evidence and scope', 1690, 80);
  connect(load, 'record', assess, 'record');
  connect(investigation, 'new_files', assess, 'response');
  const scope = split(assess, 'investigation', 2110);
  const regression = agent('Select or write regression test', 'bug-regression', scope, 2530, 0);
  const before = program('McReproduceBug', 'Verify BEFORE on original code', 2960, 80);
  connect(scope, 'context', before, 'context');
  connect(regression, 'new_files', before, 'response');
  let current = split(before, 'reproduction', 3500);
  let x = 3920;
  for (let round = 1; round <= 3; round++) {
    for (const step of ['apply', 'review']) {
      const fix = step === 'apply';
      const proposal = agent(fix ? `Fix or rework ${round}` : `Independent review ${round}`,
        fix ? 'bug-fix' : 'bug-review', current, x, 0);
      const check = program('McCheckBugFix', fix ? `Apply and verify ${round}` : `Record review ${round}`, x + 425, 80, [step]);
      connect(current, 'context', check, 'context');
      connect(proposal, 'new_files', check, 'response');
      current = check;
      x += 850;
    }
  }
  const final = program('McCheckBugFix', 'Final validation and AFTER', x, 80, ['final']);
  connect(current, 'context', final, 'context');
  const deliver = program('McPublishBugFix', 'Deliver verified Bug fix', x + 420, 80, [false]);
  connect(final, 'context', deliver, 'context');
  connect(before, 'plan', deliver, 'plan');
  connect(load, 'record', deliver, 'record');
  connect(publish, 'BOOLEAN', deliver, 'create_pr');
  preview(deliver, 'summary', 'Draft URL or local branch', x + 840, -170);
  preview(deliver, 'validation_results', 'RCA and BEFORE / AFTER', x + 840, 170);
  preview(deliver, 'patch', 'Review patch', x + 1400, -170);
  preview(deliver, 'evidence', 'Review and verification evidence', x + 1400, 280);
  const text = JSON.stringify(graph, null, 1) + '\n';
  assert.ok(graph.nodes.length <= 200 && Buffer.byteLength(text) <= 65536, 'Bug workflow exceeds Factory limits.');
  return text;
}

export function buildBugWorkflows(generated) {
  for (const { folder, definition } of definitions.values()) generated(`nodes/${folder}/node.json`, JSON.stringify(definition, null, 2) + '\n');
  generated('example_workflows/ado-bug-investigation-and-fix.json', workflow('', 'e719c4c4-9353-4981-8aab-52fe1c9835ae'));
  generated('example_workflows/ado-bug-investigation-and-fix-inline.json', workflow('-inline', '9c1090e2-1cde-4699-869c-e11d9dbd8409'));
}
