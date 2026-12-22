import { createRequire } from 'node:module';
import { join } from 'node:path';
import { requireThat } from './workspace.mjs';

const guid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function parser(dir) {
  return createRequire(join(dir, 'tools', 'x-killer', 'package.json'))('ts-morph').ts;
}

function wrapper(ts, call) {
  const parent = ts.isReturnStatement(call.parent) ? call.parent.parent.parent : call.parent;
  if (ts.isFunctionDeclaration(parent) && parent.body?.statements.length === 1) return parent;
  if (ts.isArrowFunction(parent) && ts.isVariableDeclaration(parent.parent) &&
      (parent.body === call || parent.body.statements?.length === 1)) return parent.parent;
}

export function scan(repo, workspace, alias) {
  requireThat(typeof alias === 'string' && /^[a-z][a-z0-9-]{0,63}$/i.test(alias), 'Enter a Microsoft alias.');
  repo.verify(workspace);
  const { sha } = workspace;
  const ts = parser(repo.dir);
  const hits = repo.git('grep', '-IlizF', '-e', alias, sha, '--', '*.ts', '*.tsx').split('\0').filter(Boolean);
  const targets = new Map();
  const attributed = new RegExp(`(?:^|[^a-z0-9_-])${alias}(?:@microsoft\\.com)?\\s*:`, 'i');
  for (const spec of hits) {
    requireThat(spec.startsWith(`${sha}:`), 'Unexpected Git search result.');
    const path = spec.slice(sha.length + 1);
    if (/(?:^|\/)(?:__tests__|tests?|mocks?|fixtures)(?:\/|$)|\.(?:test|spec|d)\.tsx?$/i.test(path)) continue;
    const source = repo.git('show', spec);
    if (!source.includes('isActivated')) continue;
    const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
    requireThat(!file.parseDiagnostics.length, `Cannot parse ${path}. Scan incomplete.`);
    function visit(node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
          node.expression.expression.getText(file) === 'KillSwitch' && node.expression.name.text === 'isActivated') {
        const first = node.arguments[0];
        const declaration = wrapper(ts, node);
        const evidence = node.getText(file);
        if (!declaration?.name || !ts.isIdentifier(declaration.name) || !first ||
            !ts.isStringLiteral(first) || !guid.test(first.text) || !attributed.test(evidence)) return;
        const id = first.text.toLowerCase();
        requireThat(!targets.has(id), `Multiple declarations for ${id}. Review them manually.`);
        const line = file.getLineAndCharacterOfPosition(declaration.getStart(file)).line + 1;
        requireThat(evidence.length <= 2048, `Review unusually long call in ${path}:${line}.`);
        targets.set(id, { guid: id, name: declaration.name.text, path, line, evidence });
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  repo.verify(workspace);
  const candidates = { workspace, alias, targets: [...targets.values()] };
  requireThat(JSON.stringify(candidates).length < 48_000, 'Too many candidates for one review.');
  return candidates;
}
