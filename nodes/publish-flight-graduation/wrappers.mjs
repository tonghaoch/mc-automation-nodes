import { posix } from 'node:path';
import { pinnedSourceChecker, sourceFile } from './bindings.mjs';
import { requireThat } from './workspace.mjs';

function returned(ts, statement) {
  if (ts.isBlock(statement) && statement.statements.length === 1) statement = statement.statements[0];
  if (ts.isReturnStatement(statement)) return statement.expression;
}

function branches(ts, condition) {
  const parent = condition.parent;
  if (ts.isConditionalExpression(parent) && parent.condition === condition) {
    return { owner: parent, whenTrue: parent.whenTrue, whenFalse: parent.whenFalse };
  }
  if (!ts.isIfStatement(parent) || parent.expression !== condition || !ts.isBlock(parent.parent)) return;
  const owner = parent.parent;
  if (owner.statements[0] !== parent || owner.statements.length !== (parent.elseStatement ? 1 : 2)) return;
  const whenTrue = returned(ts, parent.thenStatement);
  const whenFalse = returned(ts, parent.elseStatement ?? owner.statements[1]);
  if (whenTrue && whenFalse) return { owner, whenTrue, whenFalse };
}

export function booleanUse(ts, node, blocks) {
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
  const choice = branches(ts, node);
  if (choice) return { inverted, choice };
  if (ts.isReturnStatement(node.parent) && ts.isBlock(node.parent.parent) && node.parent.parent.statements.length === 1) {
    node = node.parent.parent;
  }
  const fn = node.parent;
  const owner = ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) ? ts.walkUpOuterExpressions(fn) : fn;
  if (ts.isExportAssignment(owner) || (ts.isFunctionDeclaration(owner) && owner.modifiers?.some(m => m.kind === k.DefaultKeyword))) {
    return { inverted, defaultExport: true };
  }
  if (!(ts.isFunctionDeclaration(owner) || ts.isMethodDeclaration(owner) || ts.isVariableDeclaration(owner) ||
        ts.isGetAccessorDeclaration(owner) || (owner !== fn && (ts.isPropertyDeclaration(owner) || ts.isPropertyAssignment(owner)))) ||
      !owner.name || !ts.isIdentifier(owner.name)) return { inverted };
  const name = owner.name.text;
  const scope = [];
  for (let parent = owner.parent; parent; parent = parent.parent) {
    if (parent.name && ts.isIdentifier(parent.name)) scope.unshift(parent.name.text);
    else if (blocks.has(parent)) scope.unshift(`#${blocks.get(parent)}`);
  }
  const callable = ts.isFunctionLike(fn) && !fn.asteriskToken && !fn.modifiers?.some(m => m.kind === k.AsyncKeyword) &&
    !fn.parameters.some(p => p.initializer);
  const local = ts.isVariableDeclaration(owner) && !callable &&
    !owner.parent.parent.modifiers?.some(m => m.kind === k.ExportKeyword);
  return { inverted, name: local ? null : name, slot: [...scope, name].join('.'), callable };
}

export function mockField(ts, field) {
  const mock = ts.findAncestor(field, p => ts.isCallExpression(p) &&
    ['jest.mock', 'vi.mock'].includes(p.expression.getText()));
  const source = mock?.arguments[0];
  if (source && ts.isStringLiteralLike(source)) return { from: source.text, key: `mock:${source.text}:${field.name.text}` };
}

export function mockFunction(ts, declaration) {
  const init = declaration?.initializer;
  return init && ts.isCallExpression(init) && ['jest.fn', 'vi.fn'].includes(init.expression.getText());
}

function dedicatedMock(ts, checker, field) {
  let ref = ts.skipOuterExpressions(field.initializer);
  if (ts.isArrowFunction(ref) || ts.isFunctionExpression(ref)) {
    const body = ts.isBlock(ref.body) ? returned(ts, ref.body) : ref.body;
    if (!body || !ts.isCallExpression(body)) return;
    ref = body.expression;
  }
  if (!ts.isIdentifier(ref)) return;
  const symbol = checker.getSymbolAtLocation(ref);
  if (!mockFunction(ts, symbol?.valueDeclaration)) return;
  function shared(node) {
    if (node === field || node === symbol.valueDeclaration) return false;
    if (ts.isIdentifier(node) && node.text === ref.text && checker.getSymbolAtLocation(node) === symbol) {
      const parent = node.parent;
      return !ts.isPropertyAccessExpression(parent) || parent.expression !== node || !parent.name.text.startsWith('mock');
    }
    return ts.forEachChild(node, shared);
  }
  if (!shared(field.getSourceFile())) return ref;
}

function referenceKey(ts, node) {
  const parent = node.parent;
  if ((ts.isPropertyAccessExpression(parent) && parent.name === node) ||
      (ts.isElementAccessExpression(parent) && parent.argumentExpression === node)) return parent.getText();
  if (parent.name === node && (ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) || ts.isPropertyDeclaration(parent))) {
    const mock = mockField(ts, parent);
    if (mock) return mock.key;
    const owner = ts.findAncestor(parent.parent, p => ts.isClassDeclaration(p) || ts.isVariableDeclaration(p));
    return `member:${owner?.name?.text ?? ''}:${node.text}`;
  }
  return node.text;
}

function expressionText(ts, node) {
  return ts.createPrinter({ removeComments: true }).printNode(ts.EmitHint.Expression, ts.skipOuterExpressions(node), node.getSourceFile());
}

export function wrapperReferences(ts, files, targets, projectOf, includeMatches) {
  const wrappers = targets.filter(t => t.retire).map(t => ({ ...t, value: t.after.endsWith('true') !== !!t.inverted }));
  if (!wrappers.length) return [];
  const refs = new Map(), names = new Set(wrappers.map(t => t.name)), searched = new Set(), exports = new Map();
  const mocks = new Set();
  let checker;
  function add(path, node) {
    if (!refs.has(path)) refs.set(path, { names: new Set(), keys: new Set(), forbidden: new Map() });
    const ref = refs.get(path);
    ref.names.add(node.text);
    ref.keys.add(referenceKey(ts, node));
    return ref;
  }
  function forward(path, name, expression, value) {
    if (!name || wrappers.some(t => t.path === path && t.start === expression.getStart())) return;
    wrappers.push({ path, name, start: expression.getStart(), end: expression.end, value });
    names.add(name);
  }
  function fromModule(path, from, name) {
    if (!from || !names.has(name)) return;
    const stem = posix.join(posix.dirname(path), from).replace(/\.js$/, '');
    for (const entry of [...wrappers, ...exports.values()]) {
      if (entry.name !== name) continue;
      const project = projectOf(entry.path);
      const module = entry.path.replace(/\.tsx?$/, '');
      if (from === project.packageName) {
        const root = `${project.projectFolder}/src/index`;
        if (module === root || (!files.has(`${root}.ts`) && !files.has(`${root}.tsx`))) return entry;
      } else if ((from.startsWith('.') && [stem, `${stem}/index`].includes(module)) ||
          from === `${project.packageName}/lib/${module.slice(project.projectFolder.length + 5)}`) return entry;
    }
  }
  for (let pass = 0; ; pass++) {
    const terms = [...names].filter(n => !searched.has(n));
    if (!terms.length) break;
    requireThat(pass < 4 && terms.length <= 64, 'Too many Flight wrapper aliases. No partial graduation.');
    includeMatches(terms);
    terms.forEach(n => searched.add(n));
    checker = pinnedSourceChecker(ts, files, projectOf);
    const imports = new Map();
    function bound(node) {
      const symbol = checker.getSymbolAtLocation(node);
      if (imports.has(symbol)) return imports.get(symbol);
      const actual = symbol?.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      for (const d of actual?.declarations ?? []) {
        const target = wrappers.find(t => d.getSourceFile().fileName === t.path && d.name?.text === t.name &&
          d.getStart() <= t.start && t.end <= d.end);
        if (target) return target;
      }
    }
    for (const [path, file] of files) {
      const blocks = new Map();
      function visit(node) {
        if (ts.isBlock(node) || ts.isCaseBlock(node) || ts.isForStatement(node)) blocks.set(node, blocks.size);
        if (ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) {
          const original = node.propertyName ?? node.name;
          const from = ts.findAncestor(node, p => ts.isImportDeclaration(p) || ts.isExportDeclaration(p))?.moduleSpecifier?.text;
          const target = bound(original) ?? bound(node.name) ?? fromModule(path, from, original.text);
          if (target) {
            requireThat(!ts.isExportSpecifier(node) || node.name.text !== 'default',
              `Cannot trace default Flight re-export in ${path}. No partial graduation.`);
            add(path, original);
            add(path, node.name);
            if (ts.isExportSpecifier(node)) {
              names.add(node.name.text);
              exports.set(`${path}:${node.name.text}`, { path, name: node.name.text, value: target.value });
            } else {
              const local = checker.getSymbolAtLocation(node.name);
              if (local) imports.set(local, target);
            }
          }
        } else if (ts.isPropertyAssignment(node) && names.has(node.name.text)) {
          if (mockField(ts, node)) mocks.add(node);
        } else if (ts.isIdentifier(node) || (ts.isStringLiteralLike(node) && ts.isElementAccessExpression(node.parent))) {
          const target = bound(node);
          if (target) {
            const ref = add(path, node);
            const expr = (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) ||
              ts.isElementAccessExpression(node.parent) ? node.parent : node;
            const parent = ts.walkUpOuterExpressions(expr);
            requireThat(!ts.isExportAssignment(parent), `Cannot trace default Flight alias in ${path}. No partial graduation.`);
            if (ts.isCallExpression(parent) && ts.skipOuterExpressions(parent.expression) === expr && !parent.arguments.length) {
              const use = booleanUse(ts, parent, blocks);
              requireThat(!use.defaultExport, `Cannot trace default Flight forwarder in ${path}. No partial graduation.`);
              const value = target.value !== use.inverted;
              if (use.callable) forward(path, use.name, parent, value);
              if (use.slot) ref.forbidden.set(use.slot, String(!value));
              if (use.choice) {
                const { owner, whenFalse, whenTrue } = use.choice;
                const { slot } = booleanUse(ts, owner, blocks);
                const yes = expressionText(ts, whenTrue);
                const no = expressionText(ts, whenFalse);
                if (slot && yes !== no) ref.forbidden.set(slot, value ? no : yes);
              }
            } else if (ts.isVariableDeclaration(parent) && parent.initializer && ts.skipOuterExpressions(parent.initializer) === expr &&
                ts.isIdentifier(parent.name) && parent.parent.flags & ts.NodeFlags.Const) {
              forward(path, parent.name.text, expr, target.value);
            }
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(file);
    }
  }
  for (const field of mocks) {
    const path = field.getSourceFile().fileName;
    if (!fromModule(path, mockField(ts, field).from, field.name.text)) continue;
    add(path, field.name);
    const local = dedicatedMock(ts, checker, field);
    if (local) add(path, local);
  }
  requireThat(wrappers.every(t => refs.get(t.path)?.names.has(t.name)), 'Cannot bind every retired Flight helper.');
  requireThat(refs.size <= 200, 'Complete Flight cleanup exceeds 200 repair files. Review the scope manually.');
  return [...refs].map(([path, ref]) => ({ path, names: [...ref.names].sort(), keys: [...ref.keys].sort(),
    forbidden: [...ref.forbidden], constantGuards: literalGuards(ts, files.get(path)).length }));
}

function literalGuards(ts, file) {
  const found = [];
  function constant(node) {
    node = ts.skipOuterExpressions(node);
    return node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword ||
      (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken && constant(node.operand));
  }
  function visit(node) {
    if ((ts.isIfStatement(node) && constant(node.expression)) || (ts.isConditionalExpression(node) && constant(node.condition)) ||
        (ts.isBinaryExpression(node) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(node.operatorToken.kind) &&
          (constant(node.left) || constant(node.right)))) found.push(node);
    if (ts.isFunctionLike(node) && node.body && (node.name || node.parent.name)) {
      const body = node.body;
      const result = ts.isBlock(body) ? returned(ts, body) : body;
      if (result && constant(result)) found.push(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return found;
}

export function remainingWrapper(ts, { path, names, keys, forbidden, constantGuards }, text) {
  const file = sourceFile(ts, path, text);
  const blocks = new Map(), wrong = new Map(forbidden);
  const at = node => file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  function visit(node) {
    if (ts.isBlock(node) || ts.isCaseBlock(node) || ts.isForStatement(node)) blocks.set(node, blocks.size);
    if ((ts.isIdentifier(node) || (ts.isStringLiteralLike(node) && (node.parent.name === node || ts.isElementAccessExpression(node.parent)))) &&
        names.includes(node.text) && keys.includes(referenceKey(ts, node))) {
      return { name: node.text, line: at(node) };
    }
    const expression = ts.isReturnStatement(node) ? node.expression : ts.isArrowFunction(node) && !ts.isBlock(node.body) ?
      node.body : ts.isVariableDeclaration(node) ? node.initializer : null;
    if (expression) {
      const { slot } = booleanUse(ts, expression, blocks);
      if (wrong.has(slot) && expressionText(ts, expression) === wrong.get(slot)) return { name: slot, line: at(node), reversed: true };
    }
    return ts.forEachChild(node, visit);
  }
  const remaining = visit(file);
  if (remaining) return remaining;
  const guard = literalGuards(ts, file)[constantGuards];
  if (guard) return { name: names[0], line: at(guard), constant: true };
}
