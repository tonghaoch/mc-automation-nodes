import { posix } from 'node:path';

// Follow the received value, not an arbitrary import or call elsewhere in the suite.
export function linkedAssertion(ts, file, title, paths, added) {
  const options = { noResolve: true, noLib: true, types: [], target: ts.ScriptTarget.Latest };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = name => name === file.fileName ? file : undefined;
  host.fileExists = () => false;
  const checker = ts.createProgram([file.fileName], options, host).getTypeChecker();
  const imports = new Set();
  const renderers = new Map();
  const modules = new Set(paths.map(path => path.replace(/\.tsx?$/, '')));
  for (const stmt of file.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause || stmt.importClause.isTypeOnly) continue;
    const specifier = stmt.moduleSpecifier.text;
    const bindings = stmt.importClause.namedBindings;
    if (['@testing-library/react', '@testing-library/react-hooks'].includes(specifier) &&
        bindings && ts.isNamedImports(bindings)) {
      for (const entry of bindings.elements) {
        const name = (entry.propertyName ?? entry.name).text;
        if (!entry.isTypeOnly && ['renderHook', 'render'].includes(name)) renderers.set(entry, name);
      }
    }
    if (!specifier.startsWith('.')) continue;
    const source = posix.join(posix.dirname(file.fileName), specifier).replace(/\.[jt]sx?$/, '');
    if (!modules.has(source) && !modules.has(`${source}/index`)) continue;
    const clause = stmt.importClause;
    if (clause.name) imports.add(clause);
    if (bindings && ts.isNamedImports(bindings)) {
      for (const spec of bindings.elements) if (!spec.isTypeOnly) imports.add(spec);
    } else if (bindings) imports.add(bindings);
  }
  const seen = new Set();
  function declaration(node) {
    const defs = checker.getSymbolAtLocation(node)?.declarations;
    return defs?.length === 1 ? defs[0] : null;
  }
  function linked(expression) {
    const node = ts.skipOuterExpressions(expression);
    if (ts.isIdentifier(node)) {
      const decl = declaration(node);
      if (!decl) return false;
      if (imports.has(decl)) return true;
      if (seen.has(decl)) return false;
      seen.add(decl);
      const variable = ts.isBindingElement(decl) ? decl.parent.parent : decl;
      return Boolean(ts.isVariableDeclaration(variable) && (variable.parent.flags & ts.NodeFlags.Const) &&
        variable.initializer && linked(variable.initializer));
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isAwaitExpression(node)) {
      return linked(node.expression);
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const renderer = renderers.get(declaration(node.expression));
      const arg = node.arguments?.[0];
      if (renderer === 'renderHook' && arg && ts.isArrowFunction(arg) && !ts.isBlock(arg.body)) return linked(arg.body);
      if (renderer === 'render' && arg) {
        const tag = ts.isJsxElement(arg) ? arg.openingElement : arg;
        return ts.isJsxSelfClosingElement(tag) || ts.isJsxOpeningElement(tag) ? linked(tag.tagName) : false;
      }
      return linked(node.expression);
    }
    return false;
  }
  let cases = 0, selected = 0, assertions = 0, matched = false, disallowed = false;
  function visit(node, inside = false) {
    if (ts.isCallExpression(node)) {
      const call = node.expression;
      if (ts.isIdentifier(call) && (call.text === 'it' || call.text === 'test')) {
        cases++;
        inside = node.arguments.length >= 2 && ts.isStringLiteralLike(node.arguments[0]) && node.arguments[0].text === title;
        if (inside) selected++;
      }
      if (inside && ts.isPropertyAccessExpression(call) && ts.isCallExpression(call.expression) &&
          ts.isIdentifier(call.expression.expression) && call.expression.expression.text === 'expect') {
        assertions++;
        const actual = call.expression.arguments[0];
        if (actual && ['toBe', 'toEqual', 'toStrictEqual'].includes(call.name.text) && linked(actual)) matched = true;
      }
    }
    if (added && ts.isIdentifier(node) &&
        ['process', 'require', 'eval', 'fetch', 'XMLHttpRequest', 'isActivated', 'WebSocket'].includes(node.text)) disallowed = true;
    if (added && ts.isImportDeclaration(node) && /^(?:node:|fs$|child_process$|https?$|net$)/.test(node.moduleSpecifier.text)) {
      disallowed = true;
    }
    ts.forEachChild(node, child => visit(child, inside));
  }
  visit(file);
  return selected === 1 && (!added || cases === 1) && assertions === 1 && matched && !disallowed;
}
