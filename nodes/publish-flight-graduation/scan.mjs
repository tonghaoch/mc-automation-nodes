import { posix } from 'node:path';
import { parser, projectsAt, requireThat } from './workspace.mjs';
import { bindings, matchesLiteral, pinnedSourceChecker, sourceFile } from './bindings.mjs';
import { booleanUse, mockField, mockFunction, wrapperReferences } from './wrappers.mjs';

export const pathLimit = 256;
const fixture = /(?:^|\/)(?:__(?:tests|mocks|fixtures)__|tests?|mocks?|fixtures|integration-tests|functional-tests|playwright)(?:\/|$)|\.(?:test|spec|mock|stories|d)\.tsx?$/i;
const control = /flight|feature|enabled|experiment|variant|activated|flag|setting/i;
const position = node => node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;
const location = node => `${node.getSourceFile().fileName}:${position(node)}`;
const moduleKey = (path, from) => from.startsWith('.') ? posix.join(posix.dirname(path), from) : from;

function holder(ts, node, flight) {
  if (!matchesLiteral(ts, node, flight)) return false;
  const parent = ts.findAncestor(node.parent, p => !ts.isOuterExpression(p));
  if (!parent || !ts.isPropertyAssignment(parent)) return parent && (ts.isVariableDeclaration(parent) || ts.isEnumMember(parent));
  if (parent.name.text === 'name' && flight.kind === 'ECS') return parent.parent.properties.some(p => p.name?.text === 'index');
  return parent.name.text === (flight.kind === 'ECS' ? 'ODBECS' : 'ODB');
}

export function remainingHolder(ts, path, text, flight) {
  function visit(node) {
    return holder(ts, node, flight) ? location(node) : ts.forEachChild(node, visit);
  }
  return visit(sourceFile(ts, path, text));
}

export function analyze(ts, files, flight, projectOf, direction) {
  const { resolve, reader, method, declaration, dynamicLookup, passive, pairedRead } =
    bindings(ts, pinnedSourceChecker(ts, files, projectOf), flight);
  const targets = new Map(), paths = new Set(), channels = new Set(), exports = new Set();
  const blocks = new Map(), candidates = new Set(), used = new Set(), descriptors = new Set();
  function verifyDeclaration(decl) {
    const variable = ts.isVariableDeclaration(decl) ? decl : ts.findAncestor(decl, ts.isVariableDeclaration);
    requireThat(!variable || (variable.parent.flags & ts.NodeFlags.Const), `Unsupported mutable Flight at ${location(decl)}.`);
    if (ts.isPropertyDeclaration(decl)) requireThat(decl.modifiers?.some(m => m.kind === ts.SyntaxKind.ReadonlyKeyword),
      `Unsupported mutable field at ${location(decl)}.`);
    if (ts.isEnumMember(decl)) requireThat(decl.parent.members.every(m => m.initializer),
      `Unsupported implicit Flight enum at ${location(decl)}.`);
    paths.add(decl.getSourceFile().fileName);
  }
  function containsTarget(node) {
    if (ts.isCallExpression(node) || ts.isFunctionLike(node)) return false;
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) return false;
    if (ts.isPropertyAssignment(node) && ['ODC', 'ECS', 'OneDrive', 'Fallback'].includes(node.name.text)) return false;
    return !!resolve(node) || dynamicLookup(node) || ts.forEachChild(node, containsTarget);
  }
  function record(node, mode, after, from) {
    if (targets.has(node)) return;
    requireThat(targets.size < 64, 'More than 64 Flight substitutions. Review the scope manually.');
    const path = node.getSourceFile().fileName;
    const evidence = node.getText();
    requireThat(evidence.length <= 2048, `Review unusually long call at ${location(node)}.`);
    const use = booleanUse(ts, node, blocks);
    const { slot, inverted, callable } = use;
    requireThat(!use.defaultExport, `Cannot trace default Flight export at ${location(node)}. No partial graduation.`);
    const name = mode === 'factory' ? node.parent.name.text : use.name;
    requireThat(mode !== 'factory' || name, `Unnamed Flight factory at ${location(node)}.`);
    paths.add(path);
    targets.set(node, { path, line: position(node), start: node.getStart(), end: node.end, evidence, mode,
      ...after && { after }, ...name && (mode === 'factory' || (callable && (mode === 'boolean' ||
        after === 'true' || after === 'false'))) && { retire: true },
      ...ts.isCallExpression(node) && { reader: node.expression.getText() },
      ...from && { readerModule: moduleKey(path, from) },
      name: name ?? null, ...slot ? { slot, inverted } : {} });
  }
  function inspectCall(call) {
    const [arg, snapshot, options] = call.arguments;
    if (!arg) return;
    const pair = pairedRead(call, direction);
    const value = pair?.target ?? resolve(arg);
    const { name, receiver, spec } = method(call);
    const looksLikeGate = control.test(name ?? call.expression.getText());
    const problem = `Ambiguous or unsupported ${flight.kind} gate at ${location(call)}.`;
    if (!value) {
      if (looksLikeGate && call.arguments.some(containsTarget)) throw new Error(problem);
      return;
    }
    const kind = pair ? 'paired' : reader(call, value.type);
    if (!kind && !looksLikeGate && flight.kind === 'FoR' && value.type === 'literal' && !value.chain.length &&
        !declaration(call.expression)) return;
    const switcher = kind === 'switcher' && call.arguments.length === 3 && ts.isObjectLiteralExpression(options) &&
      options.properties.every(p => ts.isPropertyAssignment(p) && ['experimentFlightId', 'logTag', 'killSwitch'].includes(p.name.text));
    requireThat(kind && !call.questionDotToken && !call.expression.questionDotToken && passive(arg) &&
      (!receiver || passive(receiver)) && (pair || switcher || call.arguments.length === 1 ||
        ((kind === 'snapshot' || kind === 'switcher') && call.arguments.length === 2 && passive(snapshot))), problem);
    channels.add(kind === 'video' ? 'Video Hub' : flight.kind);
    paths.add(call.getSourceFile().fileName);
    for (const decl of value.chain) verifyDeclaration(decl);
    used.add(value.origin);
    if (value.object) {
      requireThat(passive(value.object), problem);
      const fields = value.object.properties.map(p => p.name.text);
      requireThat(new Set(fields).size === fields.length, problem);
      if (value.type === 'indexed') {
        const index = value.object.properties.find(p => p.name.text === 'index')?.initializer;
        requireThat(fields.length === 2 && index && ts.isNumericLiteral(index) && Number(index.text) === flight.index,
          `Cannot confirm ECS index for ${flight.id} at ${location(call)}.`);
      } else {
        const siblings = fields.filter(f => f !== value.prop.name.text);
        if (flight.kind === 'FoR' && (siblings.length || switcher)) {
          requireThat(siblings.every(f => ['ODC', 'ECS', 'OneDrive', 'Fallback'].includes(f)), problem);
          record(value.prop.initializer, 'field');
          return;
        }
        requireThat(siblings.every(f => f === 'Fallback'), problem);
        if (value.chain.length) descriptors.add(`${value.prop.getSourceFile().fileName}:${value.prop.getText()}`);
      }
    }
    record(call, pair ? 'paired' : kind === 'factory' ? 'factory' : 'boolean', pair?.after, spec?.from);
  }
  function visit(node) {
    if (ts.isBlock(node) || ts.isCaseBlock(node) || ts.isForStatement(node)) blocks.set(node, blocks.size);
    if (ts.isPropertyAssignment(node) && node.name.text === 'id' && resolve(node.initializer) &&
        node.parent.properties.some(p => p.name?.text === 'switchType' &&
          p.initializer?.text === (flight.kind === 'ECS' ? 'ecsFlight' : 'flight'))) {
      throw new Error(`Unsupported data-driven Flight condition at ${location(node)}.`);
    }
    if (flight.kind === 'ECS' && (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
        node.expression.name?.text === 'EcsClientFlightInfo' &&
        (node.name?.text === flight.id || (node.argumentExpression && resolve(node.argumentExpression)))) {
      throw new Error(`Unsupported raw ECS index use at ${location(node)}.`);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment && (resolve(node.left) || dynamicLookup(node.left) ||
          ((ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left)) && resolve(node.left.expression)))) {
      throw new Error(`Unsupported mutation of a Flight value at ${location(node)}.`);
    }
    if (ts.isCallExpression(node)) inspectCall(node);
    if (holder(ts, node, flight)) candidates.add(node);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) &&
        node.parent.parent.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) && resolve(node.initializer)) {
      exports.add(node.name.text);
    }
    if (ts.isEnumMember(node) && resolve(node.initializer) &&
        node.parent.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) exports.add(node.name.text);
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) &&
        !['ODB', 'ODBECS', 'ECS', 'ODC', 'name', 'index'].includes(node.name.text) && resolve(node.initializer)) {
      const holder = ts.findAncestor(node.parent, ts.isVariableDeclaration);
      if (holder?.initializer && ts.skipOuterExpressions(holder.initializer) === node.parent &&
          holder.parent.parent.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) exports.add(node.name.text);
    }
    if (ts.isExportSpecifier(node) && resolve(node.propertyName ?? node.name)) {
      exports.add(node.name.text);
      paths.add(node.getSourceFile().fileName);
    }
    ts.forEachChild(node, visit);
  }
  for (const file of files.values()) {
    blocks.clear();
    visit(file);
  }
  requireThat(channels.size <= 1 && !(flight.registered && channels.has('Video Hub')),
    'Ambiguous ECS key across providers. Resolve the source before graduation.');
  const unresolved = [...candidates].filter(origin => !used.has(origin)).map(location);
  const holders = new Set();
  for (const origin of candidates) {
    if (!ts.findAncestor(origin, node => targets.has(node))) holders.add(origin.getSourceFile().fileName);
  }
  return { targets: [...targets.values()], paths, exports, unresolved, holders: [...holders].sort(), descriptors: [...descriptors] };
}

function retiredMock(ts, node, targets, keys) {
  const field = ts.findAncestor(node, ts.isPropertyAssignment);
  const mock = field && mockField(ts, field);
  if (!mock) return false;
  const property = field.name.text;
  const parent = ts.findAncestor(field.parent, ts.isPropertyAssignment);
  const reader = parent ? `${parent.name.text}.${property}` : property;
  const from = moduleKey(node.getSourceFile().fileName, mock.from);
  return keys.has(mock.key) || targets.some(t => t.readerModule === from && t.reader === reader);
}

export function controlFacts(ts, path, text, { flight, targets, descriptors = [], paths = [], retirements = [] }) {
  const file = sourceFile(ts, path, text);
  const checker = pinnedSourceChecker(ts, new Map([[path, file]]));
  const { method, declaration, resolve } = bindings(ts, checker, flight);
  const printer = ts.createPrinter({ removeComments: true });
  const print = node => node && printer.printNode(ts.EmitHint.Expression, node, file);
  const blocks = new Map(), results = new Map(), controls = [];
  const testFile = fixture.test(path);
  const retiredKeys = new Set(retirements.find(r => r.path === path)?.keys);
  const subjects = new Set();
  let references = 0;
  function recordControl(node) {
    const { name, spec } = method(node);
    const expr = node.expression.getText();
    if (!control.test(name ?? '') && !targets.some(t => t.path === path && t.reader === expr)) return;
    if (testFile && ts.isIdentifier(node.expression) && mockFunction(ts, declaration(node.expression))) {
      if (retiredMock(ts, node, targets, retiredKeys)) return;
    } else if (retiredKeys.has(expr) || (!node.arguments.length && targets.some(t => !t.retire && t.name && t.name === name))) return;
    const value = node.arguments.length && ts.skipOuterExpressions(node.arguments[0]);
    const fact = [spec, booleanUse(ts, node, blocks).inverted, print(node), value && print(declaration(value)?.initializer)];
    if (testFile && value && ts.isIdentifier(node.expression) && spec?.from.startsWith('.') &&
        !/flight|feature|experiment|variant|activated|flag|setting|enabled$/i.test(name)) {
      const source = moduleKey(path, spec.from);
      if (paths.includes(`${source}.ts`) || paths.includes(`${source}.tsx`)) {
        const key = JSON.stringify(fact);
        if (subjects.has(key)) return;
        subjects.add(key);
      }
    }
    controls.push(fact);
  }
  function visit(node) {
    if (ts.isBlock(node) || ts.isCaseBlock(node) || ts.isForStatement(node)) blocks.set(node, blocks.size);
    if (!testFile && matchesLiteral(ts, node, flight)) references++;
    if (ts.isPropertyAssignment(node) && ['ODB', 'ODBECS', 'ODC', 'ECS', 'OneDrive', 'serviceSetting'].includes(node.name.text)) {
      const target = node.name.text === (flight.kind === 'ECS' ? 'ODBECS' : 'ODB') && resolve(node.initializer);
      if (!target && !descriptors.includes(`${path}:${node.getText()}`)) controls.push([node.name.text, print(node.initializer)]);
    }
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
      const { slot, inverted } = booleanUse(ts, node, blocks);
      if (slot) results.set(slot, (node.kind === ts.SyntaxKind.TrueKeyword) !== inverted);
    }
    if (ts.isCallExpression(node)) recordControl(node);
    ts.forEachChild(node, visit);
  }
  visit(file);
  return { controls, results, references };
}

function wrapperUses(ts, file, names) {
  function visit(node) {
    if (ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) return names.has((node.propertyName ?? node.name).text);
    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      if (names.has(ts.isIdentifier(expr) ? expr.text : expr.name?.text)) return true;
    }
    return ts.forEachChild(node, visit);
  }
  return visit(file);
}

export function selectedSource(plan, path, text) {
  let boundary = text.length;
  for (const site of plan.targets.filter(t => t.path === path).sort((a, b) => b.start - a.start)) {
    requireThat(site.end <= boundary && text.slice(site.start, site.end) === site.evidence,
      `Overlapping or stale Flight source at ${path}:${site.line}.`);
    boundary = site.start;
    text = text.slice(0, site.start) + site.after + text.slice(site.end);
  }
  return text;
}

export function flightPlan(repo, request, reply, editable) {
  const { workspace: { sha }, flight, direction } = request;
  const ts = parser(repo.dir);
  const projectOf = projectsAt(repo, sha);
  const files = new Map();
  let bytes = 0;
  function load(path, includeFixtures = false) {
    requireThat(typeof path === 'string' && editable(path) && /\.tsx?$/.test(path) && (includeFixtures || !fixture.test(path)) &&
      !path.startsWith('odsp-common/ecs-flight/'), `Not an editable Flight source: ${path}.`);
    if (!files.has(path)) {
      const text = repo.git('show', `${sha}:${path}`);
      bytes += Buffer.byteLength(text);
      requireThat(files.size < pathLimit && bytes <= 32 * 1024 * 1024, 'Flight evidence exceeds 256 files or 32 MiB.');
      files.set(path, sourceFile(ts, path, text));
    }
    return files.get(path);
  }
  function search(terms, wholeWord, includeFixtures = false) {
    const hits = repo.git('grep', '-IlzF', ...wholeWord ? ['-w'] : [], ...terms.flatMap(t => ['-e', t]),
      sha, '--', '*.ts', '*.tsx').split('\0').filter(Boolean);
    const paths = hits.map(spec => {
      requireThat(spec.startsWith(`${sha}:`), 'Unexpected Git search result.');
      return spec.slice(sha.length + 1);
    }).filter(path => (includeFixtures || !fixture.test(path)) && !path.startsWith('odsp-common/ecs-flight/'));
    requireThat(paths.length <= pathLimit, 'Too many Flight search matches. Review the scope manually.');
    return paths;
  }
  const { edits, sources = [] } = reply;
  requireThat(Array.isArray(edits) && edits.length > 0 && edits.length <= 64 && Array.isArray(sources) &&
    sources.length <= pathLimit, 'Expected 1-64 Flight edits and at most 256 supporting sources.');
  for (const path of [...search([flight.id], flight.kind === 'FoR'), ...sources, ...edits.map(e => e?.path)]) load(path);
  const searched = new Set();
  let info;
  for (let pass = 0; ; pass++) {
    info = analyze(ts, files, flight, projectOf, direction);
    const names = [...info.exports].filter(n => !searched.has(n));
    if (!names.length) break;
    requireThat(pass < 4 && names.length <= 64, 'Flight export chain exceeds the verified scope.');
    const prior = files.size;
    for (const path of search(names, true)) load(path);
    if (files.size === prior) break;
    names.forEach(n => searched.add(n));
  }
  const { targets, paths, unresolved, holders, descriptors } = info;
  requireThat(!unresolved.length, `Unresolved ${flight.kind} source at ${unresolved[0]}. No partial graduation.`);
  requireThat(targets.length, `No confirmed boolean ${flight.kind} call for ${flight.id} at ${sha}.`);
  const remaining = [...edits];
  for (const site of targets) {
    const index = remaining.findIndex(e => e.path === site.path && e.line === site.line && e.before === site.evidence);
    requireThat(index >= 0, `Missing or stale Flight edit at ${site.path}:${site.line}.`);
    const [edit] = remaining.splice(index, 1);
    const choice = String(direction === 'ON');
    site.after ??= site.mode === 'factory' ? `() => ${choice}` : choice;
    requireThat(edit.after === site.after, `Wrong ${direction} replacement at ${site.path}:${site.line}.`);
  }
  requireThat(!remaining.length, `Unexpected Flight edit at ${remaining[0]?.path}:${remaining[0]?.line}.`);
  const names = new Set(targets.filter(t => !t.retire).map(t => t.name).filter(Boolean));
  if (names.size) {
    for (const path of search([...names], true)) if (!paths.has(path) && wrapperUses(ts, load(path), names)) paths.add(path);
  }
  const retirements = wrapperReferences(ts, files, targets, projectOf, terms => {
    for (const path of search(terms, true, true)) load(path, true);
  });
  for (const ref of retirements) paths.add(ref.path);
  const scope = [...new Set([...paths].map(path => projectOf(path).projectFolder))].sort();
  requireThat(scope.length <= 3, 'Flight references span more than three Rush projects. Review the scope manually.');
  const plan = { ...request, targets, holders, descriptors, retirements, paths: [...paths].sort(), scope };
  requireThat(Buffer.byteLength(JSON.stringify(plan)) < 48_000, 'Flight evidence exceeds the handoff limit.');
  return plan;
}
