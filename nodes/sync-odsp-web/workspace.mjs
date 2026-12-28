import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { isDeepStrictEqual, stripVTControlCharacters } from 'node:util';

export const repository = 'onedrive/ODSP-Web/odsp-web';
const root = '/workspaces/odsp-web';
const canonical = [
  'https://dev.azure.com/onedrive/ODSP-Web/_git/odsp-web',
  'https://onedrive.visualstudio.com/ODSP-Web/_git/odsp-web'
];
const fetchUrls = [...canonical, 'https://onedrive.visualstudio.com/ODSP-Web/_git/_optimized/odsp-web'];

export function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

export function parser(dir) {
  return createRequire(join(dir, 'tools', 'x-killer', 'package.json'))('ts-morph').ts;
}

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

export function adoToken() {
  const home = process.env.HOME;
  requireThat(home && isAbsolute(home), 'The Codespace home is unavailable.');
  const result = spawnSync(join(home, 'ado-auth-helper'), ['get-access-token'], {
    cwd: home, encoding: 'utf8', timeout: 65_000, maxBuffer: 64 * 1024, stdio: ['ignore', 'pipe', 'pipe']
  });
  const token = result.stdout?.trim();
  requireThat(result.status === 0 && token && /^[A-Za-z0-9._~-]+$/.test(token),
    'Codespace ADO sign-in unavailable. Connect VS Code and run Authenticate Azure DevOps.');
  return token;
}

export const identityUrl = 'https://dev.azure.com/onedrive/_apis/connectionData?api-version=7.1-preview';

export function adoIdentity({ authenticatedUser }) {
  const email = authenticatedUser?.properties?.Account?.$value;
  requireThat(authenticatedUser?.id && /^[a-z][a-z0-9-]*@microsoft\.com$/i.test(email),
    'Use a Microsoft user account for the Codespace ADO sign-in.');
  return { id: authenticatedUser.id, email };
}

function checkDiagnostic(output) {
  const text = stripVTControlCharacters(output);
  const lines = [];
  for (const raw of text.split(/\r?\n/)) {
    if (!/^\s*(?:Expected|Received):/i.test(raw) &&
        /ERR_PNPM_|another Rush|shrinkwrap-deps\.json|(?:error|failed|fatal).*(?:EAI_AGAIN|ECONN|ENOTFOUND|ETIMEDOUT|ENOSPC|EACCES|HTTP (401|403))|^HTTP (401|403)/i.test(raw)) return;
    if (lines.length === 30 || !/error|failed|FAIL |\.tsx?\b|\.s?css\b|Expected:|Received:|● |whitespace|blank line at EOF/i.test(raw)) continue;
    if (/authorization|password|secret|credential|bearer|_auth|token\s*[:=]/i.test(raw)) continue;
    const line = raw.replace(/https?:\/\/\S+/gi, '[url]').replace(/[A-Za-z0-9+_-]{60,}/g, '[redacted]');
    lines.push(line.slice(0, 400));
  }
  return lines.join('\n') || 'Command exited nonzero with no safe diagnostic lines. Do not guess the cause.';
}

export function command(cwd, executable, args, { allowEmpty = false, label = executable, url, token, capture = true, diagnostics = false } = {}) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0',
    ADO_AUTH_SOURCE: 'adoHelper', CI: 'true', NO_COLOR: '1' };
  if (executable === 'git') {
    const flags = ['-c', 'credential.helper=', '-c', 'http.followRedirects=false', '-c', 'http.sslVerify=true'];
    if (url) {
      requireThat(fetchUrls.includes(url), 'Unexpected ODSP-Web destination.');
      env.MC_ADO_HEADER = `Authorization: Bearer ${token ?? adoToken()}`;
      flags.push(`--config-env=http.${url}.extraHeader=MC_ADO_HEADER`);
      if (args[0] === 'merge' || args[0] === 'switch') env.GIT_NO_LAZY_FETCH = '0';
    }
    args = [...flags, ...args];
  }
  const result = spawnSync(executable, args, {
    cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'ignore', env
  });
  if (result.error) throw new Error(`${label}: ${result.error.code}`);
  if (allowEmpty && result.status === 1 && !result.stdout && !result.stderr) return '';
  if (result.status !== 0) {
    const reason = /authentication failed|could not read Username|TF401019|unauthorized/i.test(result.stderr ?? '')
      ? ' Check the Codespace Azure DevOps sign-in and repository access.' : '';
    const error = new Error(`${label} failed (${result.signal ?? result.status}).${reason}`);
    error.exitCode = result.status;
    if (diagnostics && capture && !result.signal && !reason) error.diagnostic = checkDiagnostic(`${result.stdout}\n${result.stderr}`);
    throw error;
  }
  if (!capture) return;
  return executable === 'rush' || executable === 'rushx' ? `${result.stdout}\n${result.stderr}` : result.stdout;
}

export function checkout(dir, codespace, runId, execute = command) {
  requireThat(codespace?.repository === 'odsp-microsoft/odsp-web-codespaces' && codespace.name &&
    /^[a-zA-Z0-9-]+$/.test(runId ?? ''), 'Expected Load Codespace and a Factory run ID.');
  const git = (...args) => execute(dir, 'git', args, { label: `git ${args[0]}`, allowEmpty: args[0] === 'grep',
    diagnostics: args[0] === 'diff' && args[1] === '--check' });
  const head = () => git('rev-parse', '--verify', 'HEAD').trim();
  const branch = () => git('branch', '--show-current').trim();
  function verifyRepo() {
    requireThat(realpathSync(dir) === dir && realpathSync(join(dir, '.git')) === join(dir, '.git') &&
      realpathSync(git('rev-parse', '--show-toplevel').trim()) === dir, 'Expected the primary ODSP-Web checkout.');
    const fetchUrl = git('remote', 'get-url', '--all', 'origin').trim();
    const pushUrl = git('remote', 'get-url', '--push', '--all', 'origin').trim();
    requireThat(fetchUrls.includes(fetchUrl) && canonical.includes(pushUrl), 'Unexpected ODSP-Web origin.');
    const keys = git('config', '--local', '--name-only', '--list').split('\n');
    requireThat(!keys.some(key => /^(?:http\.|url\.|remote\.origin\.(?:mirror|receivepack|uploadpack)|push\.pushoption)/i.test(key)),
      'Review local Git transport overrides before running.');
    for (const marker of ['MERGE_HEAD', 'REVERT_HEAD', 'CHERRY_PICK_HEAD', 'rebase-apply', 'rebase-merge', 'sequencer', 'BISECT_LOG']) {
      requireThat(!existsSync(join(dir, '.git', marker)), `Finish the Git operation (${marker}) first.`);
    }
    return { fetchUrl, pushUrl };
  }
  function authenticatedGit(args, token) {
    const { fetchUrl, pushUrl } = verifyRepo();
    const url = args[0] === 'push' ? pushUrl : fetchUrl;
    return execute(dir, 'git', args, { label: `git ${args[0]}`, url, token });
  }
  const isDirty = () => Boolean(git('status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none'));
  function clean(expectedBranch, expectedSha) {
    verifyRepo();
    requireThat(branch() === expectedBranch && head() === expectedSha, 'Branch or SHA changed. Stop and review the checkout.');
    requireThat(!isDirty(), 'Checkout is not clean. Preserve your work before retrying.');
  }
  function workspace() {
    const sha = head();
    clean('main', sha);
    requireThat(/^[a-f0-9]{40}$/.test(sha) && sha === git('rev-parse', 'refs/remotes/origin/main').trim(),
      'main and origin/main differ. Sync first.');
    return { repository, codespace: codespace.name, runId, branch: 'main', sha };
  }
  function verify(expected) {
    requireThat(isDeepStrictEqual(workspace(), expected), 'Workspace or SHA changed. Run a fresh scan.');
  }
  return { dir, git, authenticatedGit, head, branch, isDirty, clean, workspace, verify, verifyRepo, runId, codespace: codespace.name };
}

export async function runNode(action) {
  try {
    const inputs = JSON.parse(readFileSync(process.env.WF_INPUTS, 'utf8'));
    const repo = checkout(root, inputs.codespace, process.env.FACTORY_RUN_ID);
    const outputs = await action(repo, inputs);
    writeFileSync(process.env.WF_OUTPUTS, JSON.stringify(outputs));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
