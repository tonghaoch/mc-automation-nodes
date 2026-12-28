import { adoIdentity, adoToken, identityUrl, requireThat } from './workspace.mjs';
import { describe, family } from './policy.mjs';

const ado = 'https://dev.azure.com/onedrive/ODSP-Web/_apis/git/repositories/odsp-web/pullrequests';

export async function publisher(repo, { getToken = adoToken, request = fetch } = {}) {
  async function rest(token, url, body) {
    const method = body ? 'POST' : 'GET';
    const response = await request(url, {
      method, redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body)
    });
    requireThat(response.ok, `ADO ${method} failed (HTTP ${response.status}).`);
    try {
      return await response.json();
    } catch {
      throw new Error(`ADO ${method} returned invalid JSON. Check the Codespace sign-in.`);
    }
  }
  const identity = async token => adoIdentity(await rest(token, identityUrl));
  const initial = getToken();
  const { id, email } = await identity(initial);
  const alias = email.split('@')[0].toLowerCase();
  const name = `user/${alias}/${family === 'bug' ? 'fix-ado' : `graduate-${family}`}-${repo.runId}`;
  const ref = `refs/heads/${name}`;
  const tip = token => repo.authenticatedGit(['ls-remote', '--refs', 'origin', ref], token).trim();
  repo.git('check-ref-format', '--branch', name);
  requireThat(!tip(initial), `Remote ${name} already exists. Inspect the prior run instead of retrying.`);
  async function publish(base, patch, approved, packages) {
    const { title, lines } = describe(approved);
    const description = [
      `Factory run ${repo.runId} on main ${base}.`,
      ...lines,
      `Rush build and test: ${packages.join(', ')}.`, 'Draft only. No rollout settings changed.'
    ].join('\n');
    requireThat(description.length <= 4000, 'Draft description exceeds the ADO limit.');
    const token = getToken();
    const current = await identity(token);
    requireThat(current.id === id && current.email === email, 'ADO identity changed during graduation.');
    requireThat(repo.branch() === name && repo.head() === base, 'Branch changed before staging.');
    repo.git('add', '-u', '--', ...patch.paths);
    requireThat(repo.git('diff', '--cached', ...patch.flags, base) === patch.text &&
      repo.branch() === name && repo.head() === base, 'The staged patch changed.');
    repo.git('-c', `user.name=${alias}`, '-c', `user.email=${email}`, 'commit', '-m', title,
      '-m', 'Co-authored-by: Copilot App <223556219+Copilot@users.noreply.github.com>');
    const head = repo.head();
    repo.clean(name, head);
    requireThat(repo.git('rev-parse', 'HEAD^').trim() === base &&
      repo.git('diff', ...patch.flags, base, head) === patch.text, 'Commit differs from the validated patch.');
    const draftBody = {
      sourceRefName: ref, targetRefName: 'refs/heads/main', title, description, isDraft: true
    };
    try {
      requireThat(!tip(token), 'Remote branch appeared during graduation.');
      repo.authenticatedGit(['push', '--no-follow-tags', '--recurse-submodules=no', 'origin', `${head}:${ref}`], token);
      requireThat(tip(token) === `${head}\t${ref}`, 'Remote branch does not match the validated commit.');
      const { pullRequestId } = await rest(token, `${ado}?api-version=7.1`, draftBody);
      requireThat(Number.isSafeInteger(pullRequestId) && pullRequestId > 0, 'Missing PR ID.');
      const draft = await rest(token, `${ado}/${pullRequestId}?api-version=7.1`);
      requireThat(draft.pullRequestId === pullRequestId && draft.isDraft === true && draft.status === 'active' &&
        draft.sourceRefName === ref && draft.targetRefName === draftBody.targetRefName && draft.createdBy?.id === id &&
        draft.lastMergeSourceCommit?.commitId === head && !draft.autoCompleteSetBy && tip(token) === `${head}\t${ref}`,
      'Draft, branch or head not confirmed by ADO.');
      return { head, url: `https://dev.azure.com/onedrive/ODSP-Web/_git/odsp-web/pullrequest/${pullRequestId}` };
    } catch (error) {
      throw new Error(`${error.message} Check ADO for ${name} at ${head} before any retry.`);
    }
  }
  return { name, id, publish };
}
