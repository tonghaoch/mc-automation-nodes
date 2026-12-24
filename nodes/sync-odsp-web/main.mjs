import { requireThat, runNode } from './workspace.mjs';

function stashChanges(repo, head) {
  const message = `ODSP-Web Sync ${repo.runId}`;
  const previous = repo.git('for-each-ref', '--format=%(objectname)', 'refs/stash').trim();
  repo.git('stash', 'push', '--include-untracked', '--message', message);
  const [sha, parents, subject] = repo.git('log', '-1', '--format=%H%n%P%n%s', 'refs/stash').trim().split('\n');
  requireThat(sha !== previous && parents.split(' ')[0] === head && subject.endsWith(`: ${message}`),
    `Cannot confirm the backup. Inspect git stash list for ${message} before retrying.`);
  console.log(`Saved ${message} in local stash ${sha}. Restore on the original branch with git stash apply --index ${sha}.`);
  return sha;
}

export function sync(repo, { branch, allow_switch_to_main: allowSwitch = false, stash_changes: stash = false }) {
  requireThat(branch === 'main', 'Only main is supported.');
  requireThat(typeof allowSwitch === 'boolean' && typeof stash === 'boolean', 'Sync options must be boolean.');
  repo.verifyRepo();
  const current = repo.branch();
  requireThat(current, 'Expected a local branch. Leave detached HEAD before syncing.');
  requireThat(current === 'main' || allowSwitch, 'Not on main. Switch manually or enable allow_switch_to_main.');
  const head = repo.head();
  const before = repo.git('rev-parse', '--verify', 'refs/heads/main').trim();
  const needsBackup = stash && repo.isDirty();
  if (!needsBackup) repo.clean(current, head);
  repo.authenticatedGit(['fetch', '--no-tags', '--no-recurse-submodules', 'origin', 'refs/heads/main:refs/remotes/origin/main']);
  const sha = repo.git('rev-parse', 'FETCH_HEAD').trim();
  requireThat(repo.git('merge-base', before, sha).trim() === before, 'Local main is ahead or has diverged.');
  repo.verifyRepo();
  requireThat(repo.branch() === current && repo.head() === head && repo.git('rev-parse', '--verify', 'refs/heads/main').trim() === before,
    'Branch or SHA changed during fetch. Stop and review the checkout.');
  const stashSha = needsBackup ? stashChanges(repo, head) : '';
  repo.clean(current, head);
  if (current !== 'main') {
    repo.authenticatedGit(['switch', '--no-guess', '--no-overwrite-ignore', 'main']);
    repo.clean('main', before);
  }
  if (sha !== before) repo.authenticatedGit(['merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', sha]);
  const workspace = repo.workspace();
  requireThat(workspace.sha === sha, 'The checkout changed during sync.');
  return { workspace, sha, branch, stash_sha: stashSha };
}

if (import.meta.main) await runNode(sync);
