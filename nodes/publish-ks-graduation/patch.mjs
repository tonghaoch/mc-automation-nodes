import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parser } from './scan.mjs';
import { repository, requireThat } from './workspace.mjs';

export const rounds = 3;
export const contextLimit = 12 * 1024 * 1024;
export const digest = text => createHash('sha256').update(text).digest('hex');
const flags = ['--binary', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames'];

export function projectsAt(repo, sha) {
  const ts = parser(repo.dir);
  const rush = ts.parseConfigFileTextToJson('rush.json', repo.git('show', `${sha}:rush.json`));
  requireThat(!rush.error && Array.isArray(rush.config.projects), 'Cannot read Rush projects.');
  const projects = rush.config.projects.sort((a, b) => b.projectFolder.length - a.projectFolder.length);
  return path => {
    const project = projects.find(p => path.startsWith(`${p.projectFolder}/`));
    requireThat(project && /^(@[\w.-]+\/)?[a-z0-9][\w.-]*$/i.test(project.packageName), `Unknown Rush project: ${path}`);
    return project;
  };
}

export function editable(path) {
  return /^[\w@./-]+$/.test(path) && !path.startsWith('-') && !path.split('/').some(p => !p || p.startsWith('.')) &&
    !/(^|\/)(node_modules|dist|lib|lib-commonjs|lib-esm|lib-dts|temp|config|scripts|generated)\//i.test(path) &&
    /\.(tsx?|s?css|less|sass|snap|resx|resjson|strings\.json)$/i.test(path);
}

const guidPattern = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi;
const guids = text => (text.match(guidPattern) ?? []).map(id => id.toLowerCase());

export function checkGuids(path, before, after, approved = new Set()) {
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
  requireThat(![...remaining.values()].some(Boolean), `Unexpected GUID addition in ${path}.`);
  return removed;
}

function workspaceDiff(repo, state) {
  const { workspace } = state.approved;
  requireThat(workspace.runId === repo.runId && workspace.codespace === repo.codespace &&
    workspace.repository === repository && workspace.branch === 'main' && /^[a-f0-9]{40}$/.test(workspace.sha),
  'Wrong run, Codespace or base for this graduation.');
  requireThat(state.createPr === true
    ? /^user\/[a-z][a-z0-9-]*\/graduate-ks-[a-z0-9-]+$/i.test(state.branch) && state.branch.endsWith(`/graduate-ks-${repo.runId}`)
    : state.createPr === false && state.branch === `ks-preview/${repo.runId}`, 'Invalid graduation branch for this run.');
  repo.verifyRepo();
  requireThat(repo.branch() === state.branch && repo.head() === workspace.sha, 'Branch or HEAD moved during graduation.');
  requireThat(!repo.git('ls-files', '--others', '--exclude-standard', '-z'), 'Unexpected untracked files.');
  const text = repo.git('diff', ...flags, workspace.sha);
  requireThat(text && Buffer.byteLength(text) <= contextLimit, 'Expected a bounded, nonempty graduation patch.');
  return text;
}

export function currentDiff(repo, state) {
  const text = workspaceDiff(repo, state);
  requireThat(!repo.git('diff', '--cached', '--name-only', state.approved.workspace.sha), 'Unexpected staged changes.');
  return text;
}

export function inspect(repo, state) {
  return inspectDiff(repo, state, currentDiff(repo, state));
}

export function inspectXKiller(repo, state) {
  const { sha } = state.approved.workspace;
  const text = workspaceDiff(repo, state);
  const index = () => repo.git('diff', '--cached', ...flags, sha);
  const staged = index();
  requireThat(!staged || staged === text, 'Staged and working-tree changes differ after X-Killer. Index left intact.');
  const patch = inspectDiff(repo, state, text);
  requireThat(patch.paths.every(path => /\.tsx?$/.test(path)), 'Unexpected non-TypeScript X-Killer change.');
  if (staged) {
    const approvedProjects = new Set(state.approved.targets.map(t => patch.projectOf(t.path).projectFolder));
    requireThat([...patch.projects.values()].every(folder => approvedProjects.has(folder)), 'Out-of-scope staged X-Killer project.');
    // X-Killer runs git add . before Prettier. Only undo its exact, verified staging.
    requireThat(workspaceDiff(repo, state) === text && index() === text, 'X-Killer patch changed before unstaging.');
    repo.git('restore', '--staged', `--source=${sha}`, '--', ...patch.paths);
  }
  requireThat(currentDiff(repo, state) === text, 'X-Killer patch changed during inspection.');
  return patch;
}

function inspectDiff(repo, state, text) {
  const { workspace: { sha }, targets } = state.approved;
  const paths = repo.git('diff', '--name-only', '--no-renames', '-z', sha).split('\0').filter(Boolean);
  requireThat(paths.length && !repo.git('diff', '--diff-filter=ACRTUXB', '--name-only', sha) &&
    !/^(?:old mode |new mode |GIT binary patch|deleted file mode 120000)/m.test(text),
  'Expected only tracked text edits or deletions.');
  const projectOf = projectsAt(repo, sha);
  const projects = new Map();
  for (const path of paths) {
    requireThat(editable(path), `Unexpected change: ${path}`);
    const project = projectOf(path);
    requireThat(!state.scope || state.scope.includes(project.projectFolder), `Out-of-scope project: ${path}`);
    projects.set(project.packageName, project.projectFolder);
  }
  const ids = new Set(targets.map(t => t.guid));
  const removed = new Map();
  for (const section of text.split(/^diff --git /m).slice(1)) {
    const path = section.slice(2, section.indexOf(' b/'));
    const lines = section.slice(section.indexOf('\n@@ ')).split('\n');
    const delta = sign => lines.filter(line => line.startsWith(sign)).map(line => line.slice(1)).join('\n');
    removed.set(path, checkGuids(path, delta('-'), delta('+'), ids));
  }
  for (const { guid, path } of targets) {
    requireThat(removed.get(path)?.includes(guid), `Skipped or incomplete removal: ${guid}.`);
  }
  requireThat(!repo.git('grep', '-ilF', ...[...ids].flatMap(id => ['-e', id]), '--', '*.ts', '*.tsx'),
    'Skipped or incomplete removal: an approved GUID remains in TypeScript.');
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
  const path = join(dir, 'ks-context.json');
  const id = digest(JSON.stringify([state.approved, state.branch, state.patchHash, state.round, state.phase, state.findings]));
  const text = JSON.stringify({ ...state, id });
  requireThat(Buffer.byteLength(text) <= contextLimit, 'Graduation context exceeds 12 MiB. Use a smaller target batch.');
  writeFileSync(path, text, { flag: 'wx' });
  return { context: { path, mediaType: 'application/json' }, summary };
}

export function assertCurrent(repo, state) {
  requireThat(digest(currentDiff(repo, state)) === state.patchHash,
    'Patch changed since the last step. Inspect the checkout; do not replay X-Killer.');
}
