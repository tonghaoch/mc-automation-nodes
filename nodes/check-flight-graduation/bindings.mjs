import { posix } from 'node:path';
import { requireThat } from './workspace.mjs';

export function sourceFile(ts, path, text) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  requireThat(!file.parseDiagnostics.length, `Cannot parse ${path}. Flight analysis incomplete.`);
  return file;
}

export function pinnedSourceChecker(ts, files, projectOf) {
  const options = { noLib: true, types: [], target: ts.ScriptTarget.Latest };
  const host = ts.createCompilerHost(options);
  const modules = new Map();
  for (const path of files.keys()) {
    if (!path.includes('/src/')) continue;
    const project = projectOf?.(path);
    if (!project || !path.startsWith(`${project.projectFolder}/src/`)) continue;
    const subpath = path.slice(project.projectFolder.length + 4).replace(/\.tsx?$/, '');
    for (const name of [`${project.packageName}/lib${subpath}`, ...subpath === '/index' ? [project.packageName] : []]) {
      requireThat(!modules.has(name), `Ambiguous Flight module: ${name}.`);
      modules.set(name, path);
    }
  }
  host.getCurrentDirectory = () => '';
  host.getSourceFile = name => files.get(name);
  host.fileExists = name => files.has(name);
  host.readFile = name => files.get(name)?.text;
  host.resolveModuleNames = (names, from) => names.map(name => {
    let resolved = modules.get(name);
    if (name.startsWith('.')) {
      const stem = posix.join(posix.dirname(from), name).replace(/\.js$/, '');
      resolved = ['.ts', '.tsx', '/index.ts', '/index.tsx'].map(s => stem + s).find(p => files.has(p));
    }
    return resolved && { resolvedFileName: resolved };
  });
  return ts.createProgram([...files.keys()], options, host).getTypeChecker();
}

function imported(ts, declaration) {
  if (!declaration) return;
  const spec = ts.isImportSpecifier(declaration);
  const named = spec || ts.isNamespaceImport(declaration);
  const clause = spec ? declaration.parent.parent : named ? declaration.parent : declaration;
  if (!ts.isImportClause(clause) || clause.isTypeOnly || declaration.isTypeOnly) return;
  const from = clause.parent.moduleSpecifier.text;
  const name = spec ? (declaration.propertyName ?? declaration.name).text : named ? '*' : posix.basename(from);
  return { from, name };
}

const features = /^@msinternal\/(?:utilities-features(?:\/lib\/(?:Features|FeatureOverrides|FeaturesBasic|index))?|odsp-(?:utilities|core)-bundle)$/;
const client = /^@microsoft\/sp-core-library(?:\/lib\/SPFlight)?$/;
const ecs = /^@msinternal\/ecs-flight(?:\/lib\/Helper)?$/;
const helpers = /^(?:@ms\/app-cores-odsp(?:-legacy)?\/lib|odsp-next\/app-cores\/odsp(?:-legacy)?\/src)\/utilities\/features\/(?:isFeatureEnabled|PLTFeatures|sunnyCommercialMediaFlight)$/;
const player = 'stream/components/OnePlayerMsOdspPlaybackSources/src/bootstrapping/';

function symbols(ts, checker) {
  function symbol(ref) {
    if (ts.isElementAccessExpression(ref)) {
      const index = ts.skipOuterExpressions(ref.argumentExpression);
      if (ts.isStringLiteralLike(index) || ts.isNumericLiteral(index)) {
        return checker.getTypeAtLocation(ref.expression).getProperty(index.text);
      }
      return;
    }
    return checker.getSymbolAtLocation(ts.isPropertyAccessExpression(ref) ? ref.name : ref);
  }
  const single = s => s?.declarations?.length === 1 ? s.declarations[0] : undefined;
  const binding = node => imported(ts, single(symbol(node)));
  function declaration(ref) {
    const s = symbol(ref);
    return single(s?.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s);
  }
  function method(call) {
    const expr = call.expression;
    const receiver = ts.isPropertyAccessExpression(expr) ? expr.expression : undefined;
    let spec = binding(receiver ?? expr);
    if (receiver && ts.isPropertyAccessExpression(receiver)) {
      const namespace = binding(receiver.expression);
      if (namespace?.name === '*') spec = { from: namespace.from, name: receiver.name.text };
    }
    const name = receiver ? expr.name.text : spec?.name ?? expr.text;
    const owner = receiver && spec?.name !== '*' ? spec?.name : undefined;
    return { name, owner, receiver, spec };
  }
  return { symbol, binding, declaration, method };
}

export function matchesLiteral(ts, node, flight) {
  return (flight.kind === 'ECS' ? ts.isStringLiteralLike(node) : ts.isNumericLiteral(node)) && node.text === flight.id;
}

export function bindings(ts, checker, flight) {
  const key = flight.kind === 'ECS';
  const field = key ? 'ODBECS' : 'ODB';
  const { symbol, binding, declaration, method } = symbols(ts, checker);

  function resolve(expression, chain = []) {
    if (!expression || chain.length > 24) return;
    const node = ts.skipOuterExpressions(expression);
    if (matchesLiteral(ts, node, flight)) return { type: 'literal', origin: node, chain };
    if (ts.isObjectLiteralExpression(node)) {
      const prop = node.properties.find(p => ts.isPropertyAssignment(p) && p.name.text === field);
      const name = key && node.properties.find(p => ts.isPropertyAssignment(p) && p.name.text === 'name');
      const value = (prop || name) && resolve((prop || name).initializer, chain);
      if (value?.type !== 'literal') return;
      if (!prop && !node.properties.some(p => p.name?.text === 'index')) return;
      return { ...value, type: prop ? 'descriptor' : 'indexed', prop, object: node };
    }
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return;
    const decl = declaration(node);
    if (!decl || chain.includes(decl)) return;
    if (ts.isBindingElement(decl) && ts.isObjectBindingPattern(decl.parent) && !decl.dotDotDotToken && !decl.initializer) {
      const table = decl.parent.parent.initializer;
      const key = decl.propertyName ?? decl.name;
      if (!table || !key.text) return;
      const property = checker.getTypeAtLocation(table).getProperty(key.text);
      if (property?.declarations?.length !== 1) return;
      const member = property.declarations[0];
      return resolve(member.initializer, [...chain, decl, member]);
    }
    if (ts.isVariableDeclaration(decl) || ts.isEnumMember(decl) || ts.isPropertyAssignment(decl) ||
        ts.isPropertyDeclaration(decl)) return resolve(decl.initializer, [...chain, decl]);
  }

  function dynamicLookup(node) {
    return ts.isElementAccessExpression(node) && !symbol(node) &&
      checker.getTypeAtLocation(node.expression).getProperties().some(s => s.declarations?.some(d => resolve(d.initializer)));
  }

  function serviceWorker(call, receiver, name) {
    const file = call.getSourceFile().fileName;
    const root = 'odsp-common/odsp-serviceworker/sp-serviceworker/src/';
    if (!receiver || !file.startsWith(root) || name !== (key ? 'isEcsFlightEnabled' : 'isFlightEnabled')) return false;
    const sibling = (ref, expected) => {
      const spec = binding(ref);
      return spec && posix.join(posix.dirname(file), spec.from) === root + expected;
    };
    if (ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'current') return sibling(receiver.expression, 'SPConfig');
    if (!['this', 'this.context.config'].includes(receiver.getText())) return false;
    const cls = ts.findAncestor(call, ts.isClassDeclaration);
    if (!cls) return false;
    if (file === `${root}SPPageHandler.ts` && cls.name?.text === 'SPPageHandler') return true;
    return !cls.members.some(member => member.name?.text === name) &&
      cls.heritageClauses?.some(c => c.token === ts.SyntaxKind.ExtendsKeyword && c.types.some(t => sibling(t.expression, 'SPPageHandler')));
  }

  function localImport(call, from, name) {
    return checker.getSymbolsInScope(call, ts.SymbolFlags.Value | ts.SymbolFlags.Alias).find(s => {
      const spec = s.declarations?.length === 1 && imported(ts, s.declarations[0]);
      return spec?.from === from && spec.name === name;
    })?.getName();
  }

  function pairedRead(call, direction) {
    if (key || !ts.isIdentifier(call.expression) || call.questionDotToken || call.arguments.length !== 3) return;
    const { name, spec } = method(call);
    const [first, second, context] = call.arguments;
    if (name === 'isEAPFeatureEnabled' && spec?.from === '@msinternal/sp-vinci-data-provider') {
      const main = resolve(first);
      const early = resolve(second);
      const target = main ?? early;
      const other = main ? second : first;
      if (!target || (main && early) || target.type !== 'literal' || !ts.isNumericLiteral(other) ||
          !call.arguments.every(passive) || !ts.isIdentifier(context)) return;
      if (main && direction === 'ON') return { target, after: 'true' };
      const gate = localImport(call, '@microsoft/sp-core-library', '_SPFlight');
      if (!gate) return;
      const sibling = `${gate}.isEnabled(${other.getText()})`;
      const after = main ? `(${sibling} && ${context.text})` :
        direction === 'ON' ? `(${sibling} || ${context.text})` : sibling;
      return { target, after };
    }
    if (name === 'isFeatureOrExperimentEnabled' && spec?.from === './features' &&
        call.getSourceFile().fileName.startsWith(player)) {
      const target = resolve(first);
      if (target?.type !== 'literal' || resolve(second) || !passive(first) || !passive(context) ||
          !(passive(second) || second.getText() === '-1')) return;
      const evaluate = localImport(call, './features', 'isExperimentEnabledOrOverridden');
      if (!evaluate) return;
      const treatment = `${evaluate}(${second.getText()}, ${context.getText()}) > 0`;
      return { target, after: direction === 'ON' ? `(${treatment} || true)` : `(${treatment})` };
    }
  }

  function comparesTarget(node) {
    return (ts.isBinaryExpression(node) && (resolve(node.left) || resolve(node.right))) || ts.forEachChild(node, comparesTarget);
  }

  function reader(call, type, seen = new Set()) {
    const { name, owner, receiver, spec } = method(call);
    const file = call.getSourceFile().fileName;
    const from = spec?.from ?? '';
    const resolved = from.startsWith('.') ? posix.join(posix.dirname(file), from) : from;
    const direct = type === 'literal';
    if (direct && (owner === '_SPFlight' || owner === 'SPFlight') && name === (key ? 'isEcsFlightEnabled' : 'isEnabled') &&
        (client.test(from) || resolved === 'sp-client/spfx-core/sp-core-library/src/SPFlight')) return 'single';
    if (key && direct && !owner && name === 'isEcsFlightEnabled' && ecs.test(from)) return 'snapshot';
    if (type === 'descriptor') {
      if (features.test(from) || /^odsp-common\/utilities\/features\/src\/(?:Features|FeatureOverrides|FeaturesBasic)$/.test(resolved)) {
        if (owner === 'Features' && name === 'isFeatureEnabled') return 'single';
        if (owner === 'FeatureOverrides' && name === (key ? 'isEcsFeatureEnabled' : 'isFeatureEnabled')) return 'snapshot';
        if (!owner && name === (key ? 'isSPEcsFeatureEnabled' : 'isSPFeatureEnabled')) return 'snapshot';
      }
      if (!owner && helpers.test(resolved) && name === (key ? 'isEcsFeatureEnabled' : 'isFeatureEnabled')) return 'single';
      if (!key && from === '@msinternal/feature-switcher' && name === 'isEnabled') return 'switcher';
    }
    if (direct && name === 'isSunshineFlightEnabled' && helpers.test(resolved)) return 'single';
    if (direct && serviceWorker(call, receiver, name)) return 'snapshot';
    if (!key && direct && name === 'IsExpFeatureClientEnabled' && file.startsWith('odsp-common/jsgrid/src/') &&
        receiver?.getText() === 'Flighting.VariantConfiguration') return 'single';
    if (!key && direct && file === 'sp-client/libraries/sp-search-common/src/flights.ts' &&
        name === 'makeFlightCheck' && ts.isVariableDeclaration(call.parent)) {
      const fn = declaration(call.expression);
      return fn?.body && !comparesTarget(fn.body) ? 'factory' : undefined;
    }
    if (file.startsWith(player) &&
        ((key && type === 'indexed' && name === 'isEcsClientFlightEnabled') ||
         (!key && direct && name === 'isSpFeatureEnabled'))) return 'snapshot';
    if (key && direct && file.startsWith('odsp-next/apps/video-hub') &&
        ['useEcsBooleanSetting', 'useVideoCreatorEcsFlag', 'useDiscoverHighlightsEcsFlag'].includes(name) &&
        resolved.endsWith(`/hooks/${name}`)) return 'video';

    const decl = declaration(call.expression);
    if (decl && ts.isVariableDeclaration(decl) && !(decl.parent.flags & ts.NodeFlags.Const)) return;
    const fn = decl && ts.isVariableDeclaration(decl) ? decl.initializer : decl;
    if (!fn || seen.has(fn) || !ts.isFunctionLike(fn) || !fn.body || fn.parameters.length !== 1 ||
        !ts.isIdentifier(fn.parameters[0].name) || fn.parameters[0].initializer || fn.parameters[0].dotDotDotToken ||
        fn.asteriskToken || fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword)) return;
    const body = ts.isBlock(fn.body) ? fn.body.statements.length === 1 && ts.isReturnStatement(fn.body.statements[0]) &&
      fn.body.statements[0].expression : fn.body;
    if (!body || !ts.isCallExpression(body) || body.arguments.length !== 1 || body.questionDotToken ||
        body.expression.questionDotToken) return;
    let forwarded = ts.skipOuterExpressions(body.arguments[0]);
    let forwardedType = type;
    if (direct && ts.isObjectLiteralExpression(forwarded) && forwarded.properties.length === 1) {
      const prop = forwarded.properties[0];
      if (!ts.isPropertyAssignment(prop) || prop.name.text !== field) return;
      forwarded = prop.initializer;
      forwardedType = 'descriptor';
    }
    if (!ts.isIdentifier(forwarded) || symbol(forwarded) !== symbol(fn.parameters[0].name)) return;
    seen.add(fn);
    return ['single', 'snapshot'].includes(reader(body, forwardedType, seen)) ? 'single' : undefined;
  }

  function passive(value) {
    const node = ts.skipOuterExpressions(value);
    if (ts.isIdentifier(node) || ts.isLiteralExpression(node) ||
        [ts.SyntaxKind.ThisKeyword, ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(node.kind)) return true;
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      if (symbol(node)?.declarations?.some(ts.isGetAccessorDeclaration)) return false;
      return (!ts.isElementAccessExpression(node) || ts.isLiteralExpression(node.argumentExpression)) && passive(node.expression);
    }
    if (ts.isArrayLiteralExpression(node)) return node.elements.every(passive);
    if (ts.isObjectLiteralExpression(node)) return node.properties.every(p => ts.isPropertyAssignment(p) &&
      !ts.isComputedPropertyName(p.name) && passive(p.initializer));
    return ts.isBinaryExpression(node) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind) && passive(node.left) && passive(node.right);
  }
  return { resolve, reader, method, declaration, dynamicLookup, passive, pairedRead };
}
