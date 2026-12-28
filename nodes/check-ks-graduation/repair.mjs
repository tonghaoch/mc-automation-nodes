import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isUtf8 } from 'node:buffer';
import { assertCurrent, checkGuids, contextLimit, editable, planOf } from './patch.mjs';
import * as policy from './policy.mjs';
import { projectsAt, requireThat } from './workspace.mjs';

function source(repo, path, budget) {
  const file = join(repo.dir, path);
  const info = lstatSync(file);
  requireThat(info.isFile() && info.nlink === 1 && realpathSync(file) === file,
    `Expected a regular source file: ${path}`);
  if (info.size > budget) return null;
  const bytes = readFileSync(file);
  return !bytes.includes(0) && isUtf8(bytes) ? bytes.toString('utf8') : null;
}

export function snapshot(repo, state, patch) {
  state.files = {};
  state.diff = patch.text;
  state.omitted = 0;
  const plan = planOf(state);
  const entries = repo.git('ls-tree', '-rz', plan.workspace.sha, '--', ...state.scope);
  const changed = new Set(patch.paths);
  const references = new Set(plan.paths);
  const directories = new Set(patch.paths.map(path => dirname(path)));
  const diagnostics = state.failures.map(f => f.diagnostic).join('\n');
  const groups = [[], [], [], []];
  for (const entry of entries.split('\0')) {
    if (!entry.startsWith('100644 blob ')) continue;
    const path = entry.slice(entry.indexOf('\t') + 1);
    if (!editable(path)) continue;
    const folder = patch.projectOf(path).projectFolder;
    if (!state.scope.includes(folder)) continue;
    const relative = path.slice(folder.length + 1);
    if (!/^(src|tests?|__tests__|mocks?|fixtures|styles|loc|locales|resources)\//i.test(relative) &&
        !changed.has(path) && !(policy.family === 'flight' && references.has(path))) continue;
    if (!existsSync(join(repo.dir, path))) {
      requireThat(changed.has(path), `Missing source: ${path}`);
      continue;
    }
    const priority = changed.has(path) ? 0 : references.has(path) || diagnostics.includes(relative) ? 1 : directories.has(dirname(path)) ? 2 : 3;
    groups[priority].push(path);
  }
  if (policy.family === 'bug') {
    for (const path of patch.paths) if (!groups[0].includes(path)) groups[0].push(path);
  }
  let budget = contextLimit - Buffer.byteLength(JSON.stringify(state)) - 1024 * 1024;
  for (const path of groups.flat()) {
    const text = source(repo, path, budget);
    const size = Buffer.byteLength(JSON.stringify({ [path]: text }));
    if (text === null || size > budget) {
      requireThat(!changed.has(path), `Changed source is too large or not UTF-8: ${path}`);
      state.omitted++;
      continue;
    }
    budget -= size;
    state.files[path] = text;
  }
}

function lines(text, prefix) {
  if (!text) return '';
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;
  return body.split('\n').map(line => `${prefix}${line}\n`).join('') +
    (text.endsWith('\n') ? '' : '\\ No newline at end of file\n');
}

function count(text) {
  return text ? text.split('\n').length - Number(text.endsWith('\n')) : 0;
}

export function filePatch(path, old, next) {
  if (old === null) {
    return `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n` +
      `@@ -0,0 +1,${count(next)} @@\n${lines(next, '+')}`;
  }
  const deleted = next === null;
  const after = next ?? '';
  requireThat(old.length && old !== after && (deleted || after.trim()), `Empty or ineffective repair: ${path}`);
  return `diff --git a/${path} b/${path}\n` + (deleted ? 'deleted file mode 100644\n' : '') +
    `--- a/${path}\n+++ ${deleted ? '/dev/null' : `b/${path}`}\n` +
    `@@ -1,${count(old)} +${deleted ? 0 : 1},${count(after)} @@\n` + lines(old, '-') + lines(after, '+');
}

const suppression = /\b(?:it|test|describe)\s*\.\s*(?:skip|only|todo)\b|\b(?:xit|xdescribe|fit|fdescribe)\s*\(|eslint-disable|@ts-(?:ignore|nocheck|expect-error)|istanbul ignore|c8 ignore/gi;

export function rejectNewSuppressions(old, next, path) {
  const counts = new Map();
  const matches = text => (text.match(suppression) ?? []).map(s => s.toLowerCase().replaceAll(/\s/g, ''));
  for (const match of matches(old)) counts.set(match, (counts.get(match) ?? 0) + 1);
  for (const match of matches(next)) {
    requireThat(counts.get(match), `New test or lint suppression: ${path}`);
    counts.set(match, counts.get(match) - 1);
  }
}

export function applyEdits(repo, state, edits, dir) {
  requireThat(Array.isArray(edits) && edits.length <= 200, 'Expected at most 200 repair edits.');
  if (!edits.length) return false;
  requireThat(!state.settled, 'Review already settled. No further edits permitted.');
  const changed = new Map();
  const plan = planOf(state);
  const projectOf = projectsAt(repo, plan.workspace.sha);
  state.restorable ??= {};
  for (const edit of edits) {
    requireThat(edit && typeof edit === 'object', 'Invalid repair edit.');
    const { path, before, after, reason } = edit;
    requireThat(typeof path === 'string' && editable(path) &&
      state.scope.includes(projectOf(path).projectFolder) &&
      typeof reason === 'string' && reason.trim() && reason.length <= 500, 'Repair outside the source snapshot or missing a reason.');
    if (edit.create !== undefined) {
      requireThat(policy.family === 'bug' && path === plan.killSwitch.path && !changed.has(path) &&
        !existsSync(join(repo.dir, path)) && !Object.hasOwn(state.files, path) && typeof edit.create === 'string' &&
        edit.create.trim() && !edit.create.includes('\0') && Object.keys(edit).every(k => ['path', 'create', 'reason'].includes(k)),
      'Only the assigned new KillSwitch file can be created.');
      rejectNewSuppressions('', edit.create, path);
      checkGuids(path, '', edit.create, new Set(), plan.killSwitch.guid.toLowerCase());
      changed.set(path, edit.create);
      continue;
    }
    if (edit.restore === true) {
      requireThat(!changed.has(path) && Object.hasOwn(state.restorable, path) && !existsSync(join(repo.dir, path)) &&
        state.paths.includes(path) && edit.delete === undefined,
      'Only a previous repair deletion can be restored.');
      const saved = state.restorable[path];
      if (before === undefined && after === undefined) changed.set(path, saved);
      else {
        requireThat(policy.family === 'flight' && plan.retirements.some(r => r.path === path) && saved === before &&
          typeof after === 'string' && after.trim() && !after.includes('\0'), 'Expected the exact retired module and its cleaned replacement.');
        rejectNewSuppressions(saved, after, path);
        checkGuids(path, saved, after);
        policy.checkSource(repo, plan, path, saved, after);
        changed.set(path, after);
      }
      continue;
    }
    requireThat(Object.hasOwn(state.files, path), 'Repair outside the source snapshot.');
    const text = changed.has(path) ? changed.get(path) : state.files[path];
    requireThat(typeof text === 'string', `File already deleted: ${path}`);
    if (edit.delete === true) {
      requireThat(!changed.has(path) && before === undefined && after === undefined, 'Ambiguous file deletion.');
      changed.set(path, null);
    } else {
      requireThat(edit.delete === undefined && typeof before === 'string' && before.trim() && typeof after === 'string' &&
        !after.includes('\0'), `Invalid repair: ${path}`);
      const index = text.indexOf(before);
      requireThat(index !== -1 && text.indexOf(before, index + 1) === -1, `Expected one exact match in ${path}.`);
      changed.set(path, text.slice(0, index) + after + text.slice(index + before.length));
    }
  }
  const pending = policy.family === 'flight' && state.pendingSelection;
  if (pending) {
    for (const path of state.paths) if (!changed.has(path)) changed.set(path, state.files[path]);
  }
  if (policy.family === 'flight' && plan.retirements?.length) {
    const remaining = policy.wrapperFailures(repo, plan, changed);
    if (remaining.length) {
      state.failures = [...state.failures.filter(f => f.kind !== 'retirement'), ...remaining];
      return false;
    }
  }
  policy.checkRepairPaths?.(repo, state, changed);
  let diff = '';
  for (const [path, next] of changed) {
    const old = state.files[path] ?? null;
    let original = old;
    if (old === null) {
      delete state.restorable[path];
    } else {
      original = source(repo, path, contextLimit);
      requireThat(original !== null && (pending ? policy.selectedSource(plan, path, original) : original) === old,
        `Source changed before repair: ${path}`);
      rejectNewSuppressions(original, next ?? '', path);
      checkGuids(path, original, next ?? '', new Set(), policy.family === 'bug' ? plan.killSwitch.guid.toLowerCase() : undefined);
      policy.checkSource?.(repo, plan, path, old, next ?? '');
      if (next === null) state.restorable[path] = old;
    }
    diff += filePatch(path, original, next);
  }
  applyPatch(repo, dir, diff, () => assertCurrent(repo, state));
  if (pending) delete state.pendingSelection;
  if (policy.family === 'bug' && changed.has(plan.killSwitch.path) && !Object.hasOwn(state.files, plan.killSwitch.path)) {
    repo.git('add', '-N', '--', plan.killSwitch.path);
  }
  return true;
}

export function applyPatch(repo, dir, diff, verify) {
  const patch = join(dir, 'repair.patch');
  writeFileSync(patch, diff, { flag: 'wx' });
  verify();
  repo.git('apply', '--check', '--whitespace=nowarn', '--', patch);
  repo.git('apply', '--whitespace=nowarn', '--', patch);
}
