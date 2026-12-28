import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { verifyBug } from './ado.mjs';
import { sameRegression } from './regression.mjs';
import { parser, requireThat } from './workspace.mjs';
export { afterRegression } from './regression.mjs';

export const family = 'bug';

export const productSource = path => typeof path === 'string' && path.includes('/src/') && /\.tsx?$/.test(path) &&
  !/(?:^|\/)(?:__(?:tests|mocks|fixtures)__|tests?|mocks?|fixtures)(?:\/|$)|\.(?:test|spec|d)\.tsx?$/i.test(path);

export function checkRepairPaths(repo, state, changes) {
  const { plan } = state;
  requireThat(plan.before?.outcome === 'reproduced' && plan.before.testHash === plan.test.hash,
    'A confirmed BEFORE is required before fixing product code.');
  for (const [path, text] of changes) {
    requireThat(productSource(path) && path !== plan.test.path && text !== null && (plan.paths.includes(path) || path === plan.killSwitch.path),
      `Cannot change the regression, delete files or edit outside the investigated Bug: ${path}.`);
  }
}

export function checkTargets(repo, state, paths) {
  const { plan } = state;
  const { scope, test, before, killSwitch, workspace, createPr } = plan;
  requireThat(createPr === state.createPr && isDeepStrictEqual(scope, state.scope) &&
    before?.outcome === 'reproduced' && before.testHash === test.hash, 'Bug scope, BEFORE or Draft choice changed.');
  requireThat(paths.some(path => plan.paths.includes(path)) &&
    paths.every(path => (productSource(path) && (plan.paths.includes(path) || path === killSwitch.path)) ||
      (test.added && path === test.path)),
  'Expected a scoped product fix, not a test-only patch.');
  const added = repo.git('diff', '--name-only', '--diff-filter=A', '-z', workspace.sha).split('\0').filter(Boolean);
  requireThat(added.every(path => path === killSwitch.path || (test.added && path === test.path)) &&
    added.includes(test.path) === test.added, 'Unexpected new file in the Bug patch.');
  const hash = createHash('sha256').update(readFileSync(join(repo.dir, test.path))).digest('hex');
  requireThat(hash === test.hash, 'The regression test changed after BEFORE.');
}

function syntax(ts, file) {
  const text = ts.createPrinter({ removeComments: true }).printFile(file);
  const parsed = ts.createSourceFile(file.fileName, text, ts.ScriptTarget.Latest, true);
  requireThat(!parsed.parseDiagnostics.length, `Cannot parse the rollback projection of ${file.fileName}.`);
  const tokens = [];
  function visit(node) {
    if (ts.isToken(node)) {
      tokens.push(node.kind, ts.isJsxText(node) ? node.text : node.getText(parsed));
    } else {
      for (const child of node.getChildren(parsed)) visit(child);
    }
  }
  visit(parsed);
  return tokens;
}

// Project only the assigned guard to its activated branch, never execute Agent code to inspect it.
function rollback(ts, file, declaration, imports, name) {
  let guards = 0;
  const result = ts.transform(file, [context => {
    function visit(node) {
      if (node === declaration) return undefined;
      if (imports.has(node)) return imports.get(node);
      const condition = ts.isIfStatement(node) ? node.expression : ts.isConditionalExpression(node) ? node.condition : null;
      if (condition) {
        const expr = ts.skipOuterExpressions(condition);
        const negative = ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.ExclamationToken;
        const call = negative ? ts.skipOuterExpressions(expr.operand) : expr;
        if (ts.isCallExpression(call) && ts.isIdentifier(call.expression) && call.expression.text === name &&
            !call.arguments.length && !call.questionDotToken) {
          guards++;
          if (ts.isConditionalExpression(node)) return visit(negative ? node.whenFalse : node.whenTrue);
          const kept = negative ? node.elseStatement : node.thenStatement;
          if (!ts.isBlock(node.parent) && !ts.isSourceFile(node.parent)) return node;
          if (!kept) return undefined;
          return ts.isBlock(kept) ? ts.visitNodes(kept.statements, visit) : visit(kept);
        }
      }
      return ts.visitEachChild(node, visit, context);
    }
    return root => ts.visitNode(root, visit);
  }]);
  try {
    return { guards, tokens: syntax(ts, result.transformed[0]) };
  } finally {
    result.dispose();
  }
}

function importsName(ts, node, name) {
  const bindings = node.importClause?.namedBindings;
  return bindings && !node.importClause.isTypeOnly && ts.isNamedImports(bindings) &&
    bindings.elements.some(s => !s.isTypeOnly && !s.propertyName && s.name.text === name);
}

export function checkProtection(repo, state) {
  const ts = parser(repo.dir);
  const ks = state.plan.killSwitch;
  const problems = [];
  const owners = [], consumers = [];
  let guids = 0, guards = 0;
  for (const path of state.paths) {
    if (path === state.plan.test.path) continue;
    const text = readFileSync(join(repo.dir, path), 'utf8');
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const original = path === ks.path ? '' : repo.git('show', `${state.plan.workspace.sha}:${path}`);
    const base = ts.createSourceFile(path, original, ts.ScriptTarget.Latest, true);
    guids += text.toLowerCase().split(ks.guid.toLowerCase()).length - 1;
    if (file.parseDiagnostics.length) {
      problems.push(path);
      continue;
    }
    const sp = path.startsWith('sp-client/');
    const api = sp ? '_SPKillSwitch' : 'KillSwitch';
    const module = sp ? '@microsoft/sp-core-library' : '@msinternal/utilities-killswitch';
    const imports = new Map();
    let imported = false;
    for (const node of file.statements.filter(ts.isImportDeclaration)) {
      const from = node.moduleSpecifier.text;
      const local = from === module && importsName(ts, node, api);
      const shared = from.startsWith('.') && importsName(ts, node, ks.name);
      if (!local && !shared) continue;
      if (shared) consumers.push({ path, module: posix.join(posix.dirname(path), from).replace(/\.[jt]sx?$/, '') });
      if (local) {
        imported = true;
        if (base.statements.some(s => ts.isImportDeclaration(s) && s.moduleSpecifier.text === module && importsName(ts, s, api))) continue;
      }
      const clause = node.importClause;
      const rest = clause.namedBindings.elements.filter(e => e.name.text !== (local ? api : ks.name));
      const bindings = rest.length ? ts.factory.updateNamedImports(clause.namedBindings, rest) : undefined;
      imports.set(node, !bindings && !clause.name ? undefined : ts.factory.updateImportDeclaration(node, node.modifiers,
        ts.factory.updateImportClause(clause, false, clause.name, bindings), node.moduleSpecifier, node.attributes));
    }
    const declaration = file.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === ks.name);
    if (declaration) {
      const body = declaration.body?.statements;
      const call = body?.length === 1 && ts.isReturnStatement(body[0]) && body[0].expression;
      if (imported && !declaration.parameters.length && !declaration.asteriskToken &&
          !declaration.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) && call && ts.isCallExpression(call) &&
          call.expression.getText(file) === `${api}.isActivated` && call.arguments.length === 1 &&
          ts.isStringLiteral(call.arguments[0]) && call.arguments[0].text === ks.guid &&
          call.getText(file).includes(ks.date) && call.getText(file).toLowerCase().includes(ks.alias)) owners.push(path);
    }
    const projected = rollback(ts, file, declaration, imports, ks.name);
    guards += projected.guards;
    if (!isDeepStrictEqual(syntax(ts, base), projected.tokens) || (!declaration && !consumers.some(c => c.path === path))) {
      problems.push(path);
    }
  }
  if (owners.length !== 1 || guids !== 1 || !guards || problems.length ||
      consumers.some(c => c.module !== owners[0].replace(/\.[jt]sx?$/, ''))) {
    state.failures.push({ label: 'KillSwitch', error: 'Missing or ineffective rollback guard.',
      diagnostic: `Define ${ks.name} once with the assigned GUID, date and alias. Its activated branch must reproduce the original source. Check ${problems.join(', ') || ks.name}.` });
  }
}

export async function verifyDelivery(state, inputs, ado) {
  const { plan, after, patchHash } = state;
  const { workspace, bug, createPr, id, before, test } = plan;
  requireThat(isDeepStrictEqual(inputs.plan, plan) && isDeepStrictEqual(inputs.record, { workspace, bug, createPr, id }),
    'Original ADO Bug binding or BEFORE evidence changed.');
  requireThat(sameRegression(before, after) && after.patchHash === patchHash && after.testHash === test.hash,
    'Verified AFTER on the reviewed patch is required.');
  await verifyBug(bug, ado);
}

export function describe({ bug, test, killSwitch }) {
  return {
    title: `Fix ODSP-Web Bug ${bug.id}`,
    lines: [`${bug.url} (revision ${bug.rev}).`, `Regression: ${test.path}. Reproduced before, passed after.`,
      `Emergency rollback: ${killSwitch.name} (${killSwitch.guid}).`, 'Local test verification only. No live browser verification.']
  };
}
