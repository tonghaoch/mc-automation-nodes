import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkTargets, family } from './policy.mjs';
import { projectsAt, repository, requireThat } from './workspace.mjs';

export const rounds = 3;
export const contextLimit = 12 * 1024 * 1024;
export const planOf = state => family === 'ks' ? state.approved : state.plan;
export const digest = text => createHash('sha256').update(text).digest('hex');
const flags = ['--binary', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames'];

export function editable(path) {
  return /^[\w@./-]+$/.test(path) && !path.startsWith('-') && !path.split('/').some(p => !p || p.startsWith('.')) &&
    !/(^|\/)(node_modules|dist|lib|lib-commonjs|lib-esm|lib-dts|temp|config|scripts|generated)\//i.test(path) &&
    /\.(tsx?|s?css|less|sass|snap|resx|resjson|strings\.json)$/i.test(path);
}

const guidPattern = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi;
const guids = text => (text.match(guidPattern) ?? []).map(id => id.toLowerCase());

export function checkGuids(path, before, after, approved = new Set(), added) {
  const remaining = new Map();
  for (const id of guids(after)) remaining.set(id, (remaining.get(id) ?? 0) + 1);
  const removed = [];
  for (const id of guids(before)) {
    if (remaining.get(id)) remaining.set(id, remaining.get(id) - 1);
    else removed.push(id);
  }
  const fixture = /(?:^|\/)(?:__tests__|tests?|mocks?|fixtures)\/|\.(?:spec|test)\.tsx?$|\.snap$/i.test(path);
  for (const id of removed) {
    requireThat(approved.has(id) || (fixture && !/KillSwitch|isActivated/i.test(before)), `Unexpected GUID removal: ${id}.`);
  }
  requireThat(![...remaining].some(([id, count]) => count && (id !== added || count !== 1)), `Unexpected GUID addition in ${path}.`);
  return removed;
}

function workspaceDiff(repo, state) {
  const { workspace } = planOf(state);
  requireThat(workspace.runId === repo.runId && workspace.codespace === repo.codespace &&
    workspace.repository === repository && workspace.branch === 'main' && /^[a-f0-9]{40}$/.test(workspace.sha),
  'Wrong run, Codespace or base for this graduation.');
  const suffix = family === 'bug' ? 'fix-ado' : `graduate-${family}`;
  requireThat(state.createPr === true
    ? /^user\/[a-z][a-z0-9-]*\/[a-z0-9-]+$/i.test(state.branch) && state.branch.endsWith(`/${suffix}-${repo.runId}`)
    : state.createPr === false && state.branch === `${family}-preview/${repo.runId}`, 'Invalid graduation branch for this run.');
  repo.verifyRepo();
  requireThat(repo.branch() === state.branch && repo.head() === workspace.sha, 'Branch or HEAD moved during graduation.');
  requireThat(!repo.git('ls-files', '--others', '--exclude-standard', '-z'), 'Unexpected untracked files.');
  const text = repo.git('diff', ...flags, workspace.sha);
  const baseline = !state.settled && (
    (family === 'bug' && !state.plan.test.added && (!state.patchHash || state.patchHash === digest(''))) ||
    (family === 'flight' && state.pendingSelection && state.plan.retirements.length && state.patchHash === digest('')));
  requireThat((text || baseline) && Buffer.byteLength(text) <= contextLimit, 'Expected a bounded, nonempty patch.');
  return text;
}

export function currentDiff(repo, state) {
  const text = workspaceDiff(repo, state);
  requireThat(!repo.git('diff', '--cached', '--name-only', planOf(state).workspace.sha), 'Unexpected staged changes.');
  return text;
}

export function inspect(repo, state) {
  return inspectDiff(repo, state, currentDiff(repo, state));
}

export function inspectXKiller(repo, state) {
  const { workspace: { sha }, targets } = planOf(state);
  const text = workspaceDiff(repo, state);
  const index = () => repo.git('diff', '--cached', ...flags, sha);
  const staged = index();
  requireThat(!staged || staged === text, 'Staged and working-tree changes differ after X-Killer. Index left intact.');
  const patch = inspectDiff(repo, state, text);
  requireThat(patch.paths.every(path => /\.tsx?$/.test(path)), 'Unexpected non-TypeScript X-Killer change.');
  if (staged) {
    const allowedProjects = new Set(state.scope ?? targets.map(t => patch.projectOf(t.path).projectFolder));
    requireThat([...patch.projects.values()].every(folder => allowedProjects.has(folder)), 'Out-of-scope staged X-Killer project.');
    // X-Killer runs git add . before Prettier. Only undo its exact, verified staging.
    requireThat(workspaceDiff(repo, state) === text && index() === text, 'X-Killer patch changed before unstaging.');
    repo.git('restore', '--staged', `--source=${sha}`, '--', ...patch.paths);
  }
  requireThat(currentDiff(repo, state) === text, 'X-Killer patch changed during inspection.');
  return patch;
}

function inspectDiff(repo, state, text) {
  const plan = planOf(state);
  const { workspace: { sha } } = plan;
  const paths = repo.git('diff', '--name-only', '--no-renames', '-z', sha).split('\0').filter(Boolean);
  const filter = family === 'bug' ? '--diff-filter=CDRTUXB' : '--diff-filter=ACRTUXB';
  requireThat(paths.length && !repo.git('diff', filter, '--name-only', sha) &&
    !/^(?:old mode |new mode |GIT binary patch|deleted file mode 120000)/m.test(text),
  'Unexpected file type, mode or unsupported change.');
  const projectOf = projectsAt(repo, sha);
  const projects = new Map();
  const validationPaths = family === 'flight' ? new Set([...paths, ...plan.paths]) :
    family === 'bug' ? new Set([...paths, plan.test.path]) : paths;
  for (const path of validationPaths) {
    requireThat(editable(path), `Unexpected change: ${path}`);
    const project = projectOf(path);
    requireThat(!state.scope || state.scope.includes(project.projectFolder), `Out-of-scope project: ${path}`);
    projects.set(project.packageName, project.projectFolder);
  }
  const ids = new Set(family === 'ks' ? plan.targets.map(t => t.guid) : []);
  const removed = new Map();
  for (const section of text.split(/^diff --git /m).slice(1)) {
    const path = section.slice(2, section.indexOf(' b/'));
    if (family === 'bug' && plan.test.added && path === plan.test.path) continue;
    const lines = section.slice(section.indexOf('\n@@ ')).split('\n');
    const delta = sign => lines.filter(line => line.startsWith(sign)).map(line => line.slice(1)).join('\n');
    removed.set(path, checkGuids(path, delta('-'), delta('+'), ids,
      family === 'bug' ? plan.killSwitch.guid.toLowerCase() : undefined));
  }
  checkTargets(repo, state, paths, removed);
  return { text, paths, projects, flags, projectOf };
}

export function readJson(input, limit = contextLimit) {
  const files = Array.isArray(input) ? input : [input];
  requireThat(files.length === 1 && files[0]?.mediaType === 'application/json' && statSync(files[0].path).size <= limit,
    'Expected exactly one bounded application/json file.');
  try {
    return JSON.parse(readFileSync(files[0].path, 'utf8'));
  } catch {
    throw new Error('Unreadable JSON handoff.');
  }
}

export function handoff(state, dir, summary) {
  const path = join(dir, `${family}-context.json`);
  const id = digest(JSON.stringify([planOf(state), state.branch, state.patchHash, state.round, state.phase, state.findings]));
  const text = JSON.stringify({ ...state, id });
  requireThat(Buffer.byteLength(text) <= contextLimit, 'Graduation context exceeds 12 MiB. Use a smaller target batch.');
  writeFileSync(path, text, { flag: 'wx' });
  return { context: { path, mediaType: 'application/json' }, summary };
}

export function assertCurrent(repo, state) {
  requireThat(digest(currentDiff(repo, state)) === state.patchHash,
    `Patch changed since the last step. Inspect the checkout; do not replay ${family === 'flight' ? 'the graduation' : 'X-Killer'}.`);
}
