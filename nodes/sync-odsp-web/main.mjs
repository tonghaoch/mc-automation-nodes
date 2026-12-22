import { requireThat, runNode } from './workspace.mjs';

export function sync(repo, { branch }) {
  requireThat(branch === 'main', 'Only main is supported.');
  const before = repo.head();
  repo.clean('main', before);
  repo.authenticatedGit(['fetch', '--no-tags', '--no-recurse-submodules', 'origin', 'refs/heads/main:refs/remotes/origin/main']);
  const sha = repo.git('rev-parse', 'FETCH_HEAD').trim();
  repo.clean('main', before);
  requireThat(repo.git('merge-base', before, sha).trim() === before, 'Local main is ahead or has diverged.');
  if (sha !== before) repo.authenticatedGit(['merge', '--ff-only', sha]);
  const workspace = repo.workspace();
  requireThat(workspace.sha === sha, 'The checkout changed during sync.');
  return { workspace, sha, branch };
}

if (import.meta.main) await runNode(sync);
