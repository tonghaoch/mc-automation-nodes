import { parser, projectsAt, requireThat } from './workspace.mjs';

const registry = 'odsp-common/ecs-flight/src/EcsClientFlights.json';
const fixture = /(?:^|\/)(?:__(?:tests|mocks|fixtures)__|tests?|mocks?|fixtures)(?:\/|$)|\.(?:test|spec|d)\.tsx?$/i;

export function identify(input, manifest) {
  requireThat(typeof input === 'string' && input.trim() && input.length <= 256 && !/[\x00-\x1f,;]/.test(input),
    'Enter one FoR ExpFeature number or exact ECS flight name.');
  const id = input.trim();
  requireThat(manifest && typeof manifest === 'object' && !Array.isArray(manifest), 'Invalid ECS client flight registry.');
  if (/^\d+$/.test(id)) {
    requireThat(!Object.hasOwn(manifest, id), 'Ambiguous numeric ECS name and FoR number.');
    requireThat(!id.startsWith('0') && Number.isSafeInteger(Number(id)), 'Expected a positive FoR number without leading zeros.');
    return { kind: 'FoR', id };
  }
  requireThat(Object.hasOwn(manifest, id) && Number.isSafeInteger(manifest[id]) && manifest[id] >= 0,
    `Not an exact ECS name in ${registry}. Check spelling and case.`);
  return { kind: 'ECS', id };
}

function booleanUse(ts, node, blocks) {
  const k = ts.SyntaxKind;
  let inverted = false;
  let direct = true;
  while (node.parent) {
    const parent = node.parent;
    if (ts.isPrefixUnaryExpression(parent) && parent.operator === k.ExclamationToken) {
      inverted = !inverted;
    } else if (ts.isBinaryExpression(parent)) {
      const op = parent.operatorToken.kind;
      if (op === k.AmpersandAmpersandToken || op === k.BarBarToken) {
        direct = false;
      } else {
        const other = ts.skipOuterExpressions(parent.left === node ? parent.right : parent.left);
        if (![k.TrueKeyword, k.FalseKeyword].includes(other.kind) ||
            ![k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken].includes(op)) break;
        if ((op === k.EqualsEqualsEqualsToken) === (other.kind === k.FalseKeyword)) inverted = !inverted;
      }
    } else if (!ts.isOuterExpression(parent) || parent.expression !== node) break;
    node = parent;
  }
  if (!direct) return { inverted };
  if (ts.isReturnStatement(node.parent) && ts.isBlock(node.parent.parent) && node.parent.parent.statements.length === 1) {
    node = node.parent.parent;
  }
  const fn = node.parent;
  const owner = ts.isArrowFunction(fn) ? fn.parent : fn;
  if (!(ts.isFunctionDeclaration(owner) || ts.isMethodDeclaration(owner) || ts.isVariableDeclaration(owner)) ||
      !owner.name || !ts.isIdentifier(owner.name)) return { inverted };
  const name = owner.name.text;
  const scope = [];
  for (let parent = owner.parent; parent; parent = parent.parent) {
    if (parent.name && ts.isIdentifier(parent.name)) scope.unshift(parent.name.text);
    else if (blocks.has(parent)) scope.unshift(`#${blocks.get(parent)}`);
  }
  const local = ts.isVariableDeclaration(owner) && !ts.isArrowFunction(fn) &&
    !owner.parent.parent.modifiers?.some(m => m.kind === k.ExportKeyword);
  return { inverted, name: local ? null : name, slot: [...scope, name].join('.') };
}

function reportedName(ts, call) {
  const ret = ts.findAncestor(call, ts.isReturnStatement);
  const fn = ret && ts.findAncestor(ret, ts.isFunctionDeclaration);
  return fn && ts.isSourceFile(fn.parent) ? fn.name?.text ?? null : null;
}

export function analyze(ts, path, text, flight) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  requireThat(!file.parseDiagnostics.length, `Cannot parse ${path}. Flight analysis incomplete.`);
  const options = { noLib: true, noResolve: true, types: [], target: ts.ScriptTarget.Latest };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = name => name === path ? file : undefined;
  host.fileExists = () => false;
  const checker = ts.createProgram([path], options, host).getTypeChecker();
  const printer = ts.createPrinter({ removeComments: true });
  const targets = [], controls = [], results = new Map();
  const blocks = new Map();
  const constants = new Set(), used = new Set(), args = new Set();
  const ecs = flight.kind === 'ECS';
  const method = ecs ? 'isEcsFlightEnabled' : 'isEnabled';
  function literal(node) {
    if (!node) return false;
    const value = ts.skipOuterExpressions(node);
    return (ecs ? ts.isStringLiteralLike(value) : ts.isNumericLiteral(value)) && value.text === flight.id;
  }
  function declaration(node) {
    const declarations = checker.getSymbolAtLocation(node)?.declarations;
    return declarations?.length === 1 ? declarations[0] : undefined;
  }
  function imported(node) {
    const spec = declaration(node);
    if (!spec || !ts.isImportSpecifier(spec) || spec.isTypeOnly || spec.parent.parent.isTypeOnly) return;
    return { name: (spec.propertyName ?? spec.name).text, from: spec.parent.parent.parent.moduleSpecifier.text };
  }
  function visit(node) {
    if (ts.isBlock(node) || ts.isCaseBlock(node) || ts.isForStatement(node)) blocks.set(node, blocks.size);
    if ((ts.isVariableDeclaration(node) || ts.isEnumMember(node)) && literal(node.initializer)) constants.add(node);
    if (ts.isCallExpression(node)) inspectCall(node);
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
      const { slot, inverted } = booleanUse(ts, node, blocks);
      if (slot) results.set(slot, (node.kind === ts.SyntaxKind.TrueKeyword) !== inverted);
    }
    if (node.parent && ts.isCallExpression(node.parent) && literal(node) && !args.has(node) && !fixture.test(path) &&
        (ecs || node.parent.expression.getText(file).includes('isEnabled'))) {
      throw new Error(`Unsupported ${flight.kind} call in ${path}. Review indirect references manually.`);
    }
    ts.forEachChild(node, visit);
  }
  function inspectCall(call) {
    const expr = call.expression;
    const member = ts.isPropertyAccessExpression(expr);
    if (!member && !ts.isIdentifier(expr)) return;
    const binding = imported(member ? expr.expression : expr);
    const methodName = member ? expr.name.text : binding?.name ?? expr.text;
    const [arg] = call.arguments;
    if (!arg || !['isEnabled', 'isEcsFlightEnabled', 'isActivated', 'getEcsExperimentVariant'].includes(methodName)) return;
    const value = ts.skipOuterExpressions(arg);
    const decl = ts.isIdentifier(value) || ts.isPropertyAccessExpression(value) ? declaration(value) : undefined;
    const init = decl && (ts.isVariableDeclaration(decl) || ts.isEnumMember(decl)) ? decl.initializer : undefined;
    if (methodName !== method || !(literal(arg) || literal(init))) {
      if (methodName === method && !ts.isLiteralExpression(value) && arg.getText(file).includes(flight.id)) {
        throw new Error(`Unsupported ${method} argument in ${path}.`);
      }
      controls.push([binding, booleanUse(ts, call, blocks).inverted, printer.printNode(ts.EmitHint.Expression, call, file),
        init && printer.printNode(ts.EmitHint.Expression, init, file)]);
      return;
    }
    const source = member
      ? binding?.from === '@microsoft/sp-core-library' && binding.name === '_SPFlight'
      : ecs && binding?.from === '@msinternal/ecs-flight';
    const line = file.getLineAndCharacterOfPosition(call.getStart(file)).line + 1;
    requireThat(source && !call.questionDotToken && !expr.questionDotToken && call.arguments.length === 1 &&
      (!member || ts.isIdentifier(expr.expression)), `Ambiguous or unsupported ${method} binding at ${path}:${line}.`);
    if (init) {
      const local = ecs ? ts.isIdentifier(value) && ts.isVariableDeclaration(decl) &&
        (decl.parent.flags & ts.NodeFlags.Const) && !decl.parent.parent.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)
        : ts.isPropertyAccessExpression(arg) && ts.isEnumMember(decl) && ts.isNumericLiteral(init) &&
          ts.isSourceFile(decl.parent.parent) && !decl.parent.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) &&
          decl.parent.members.every(m => m.initializer);
      requireThat(local, `Unsupported Flight constant at ${path}:${line}.`);
      used.add(decl);
    } else if (!ecs) {
      requireThat(arg.getText(file) === flight.id, `Unsupported FoR literal at ${path}:${line}.`);
    }
    args.add(arg);
    args.add(value);
    const evidence = call.getText(file);
    requireThat(evidence.length <= 2048, `Review unusually long call at ${path}:${line}.`);
    const { name, slot, inverted } = booleanUse(ts, call, blocks);
    targets.push({ path, line, start: call.getStart(file), end: call.end, name: name ?? null, evidence,
      ...slot ? { slot, enabledResult: !inverted } : {}, ...ecs ? {} : { reportedName: reportedName(ts, call) } });
  }
  visit(file);
  if (constants.size) {
    const enums = new Set([...constants].filter(ts.isEnumMember).map(decl => decl.parent));
    const names = new Set([...constants, ...enums].map(decl => decl.name.getText(file)));
    function checkUse(node) {
      if (ts.isIdentifier(node) && names.has(node.text)) {
        const decl = declaration(node);
        const ref = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node;
        if (ts.isExportSpecifier(node.parent) || (constants.has(decl) && decl.name !== node && !args.has(ref)) ||
            (enums.has(decl) && decl.name !== node && !ts.isPropertyAccessExpression(node.parent))) {
          throw new Error(`Unsupported use of ${node.text} in ${path}. Review indirect references manually.`);
        }
      }
      ts.forEachChild(node, checkUse);
    }
    checkUse(file);
  }
  return { targets, controls, results, unbound: [...constants].some(decl => !used.has(decl)) };
}

function matches(repo, sha, terms, wholeWord) {
  const hits = repo.git('grep', '-IlzF', ...wholeWord ? ['-w'] : [], ...terms.flatMap(t => ['-e', t]),
    sha, '--', '*.ts', '*.tsx').split('\0').filter(Boolean);
  requireThat(hits.length <= 256, 'Too many source matches for one Flight. Review the scope manually.');
  return hits.map(spec => {
    requireThat(spec.startsWith(`${sha}:`), 'Unexpected Git search result.');
    return spec.slice(sha.length + 1);
  }).filter(path => !path.startsWith('odsp-common/ecs-flight/'));
}

export function scan(repo, workspace, input, createPr) {
  requireThat(typeof createPr === 'boolean', 'Expected an explicit Draft switch.');
  repo.verify(workspace);
  const { sha } = workspace;
  const flight = identify(input, JSON.parse(repo.git('show', `${sha}:${registry}`)));
  const ts = parser(repo.dir);
  const targets = [];
  let bytes = 0;
  for (const path of matches(repo, sha, [flight.id], flight.kind === 'FoR')) {
    if (fixture.test(path)) continue;
    const text = repo.git('show', `${sha}:${path}`);
    bytes += Buffer.byteLength(text);
    requireThat(bytes <= 32 * 1024 * 1024, 'Flight source scan exceeds 32 MiB.');
    const analysis = analyze(ts, path, text, flight);
    requireThat(!analysis.unbound, `Cannot resolve a ${flight.kind} constant in ${path}. Review indirect uses manually.`);
    targets.push(...analysis.targets);
    requireThat(targets.length <= 64, 'More than 64 Flight calls. Review the scope manually.');
  }
  requireThat(targets.length, `No supported ${flight.kind} application call for ${flight.id} at ${sha}.`);
  const names = [...new Set(targets.map(t => t.name ?? t.reportedName).filter(Boolean))];
  const paths = new Set(targets.map(t => t.path));
  if (names.length) for (const path of matches(repo, sha, names, true)) paths.add(path);
  const projectOf = projectsAt(repo, sha);
  const scope = [...new Set([...paths].map(path => projectOf(path).projectFolder))].sort();
  requireThat(scope.length <= 3, 'Flight references span more than three Rush projects. Review the scope manually.');
  const candidates = { workspace, flight, createPr, targets, paths: [...paths].sort(), scope };
  requireThat(Buffer.byteLength(JSON.stringify(candidates)) < 48_000, 'Flight evidence exceeds the approval limit.');
  repo.verify(workspace);
  return candidates;
}
