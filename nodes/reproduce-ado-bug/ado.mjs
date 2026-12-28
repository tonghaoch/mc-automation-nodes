import { adoIdentity, adoToken, identityUrl, requireThat } from './workspace.mjs';

const org = 'https://dev.azure.com/onedrive';
const link = /^https:\/\/(?:dev\.azure\.com\/onedrive|onedrive\.visualstudio\.com(?:\/DefaultCollection)?)\/([^/?#\\]+)\/_workitems\/edit\/([1-9]\d{0,9})\/?(?:[?#].*)?$/i;

export function bugLink(url) {
  const match = typeof url === 'string' && url.length <= 2048 && link.exec(url.trim());
  requireThat(match, 'Enter one onedrive Azure DevOps Bug link: https://dev.azure.com/onedrive/<project>/_workitems/edit/<id>.');
  let project;
  try { project = decodeURIComponent(match[1]); } catch { throw new Error('Invalid project in Bug URL.'); }
  requireThat(/^[a-z0-9][a-z0-9 ._-]{0,127}$/i.test(project) && project === project.trim(), 'Invalid project in Bug URL.');
  const id = Number(match[2]);
  return { id, project, url: `${org}/${encodeURIComponent(project)}/_workitems/edit/${id}` };
}

export function reader({ getToken = adoToken, request = fetch } = {}) {
  let token;
  async function get(url, limit = 2 * 1024 * 1024, optional = false) {
    requireThat(url.startsWith(`${org}/`), 'Unexpected ADO destination.');
    token ??= getToken();
    const response = await request(url, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { Authorization: `Bearer ${token}`, Accept: '*/*' }
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (optional && [403, 404].includes(response.status)) return { unavailable: `HTTP ${response.status}` };
      throw new Error(`ADO Bug read failed (HTTP ${response.status}). Check Codespace sign-in and work item access.`);
    }
    const chunks = [];
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > limit && optional) return { unavailable: 'size limit' };
      requireThat(total <= limit, 'ADO response exceeds the workflow limit.');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (url.includes('/attachments/')) return { bytes };
    try { return JSON.parse(bytes.toString('utf8')); } catch { throw new Error('ADO did not return JSON. Check the Codespace sign-in.'); }
  }
  async function read(url) {
    const bug = bugLink(url);
    const wit = `${org}/${encodeURIComponent(bug.project)}/_apis/wit`;
    const item = await get(`${wit}/workitems/${bug.id}?$expand=Relations&api-version=7.1`);
    const fields = item.fields;
    requireThat(item.id === bug.id && Number.isSafeInteger(item.rev) && item.rev > 0 &&
      fields?.['System.TeamProject']?.toLowerCase() === bug.project.toLowerCase(), 'ADO work item identity or revision mismatch.');
    requireThat(fields['System.WorkItemType'] === 'Bug', 'The linked work item is not an ADO Bug.');
    const { id, email } = adoIdentity(await get(identityUrl));
    return { wit, item, bug: { ...bug, rev: item.rev, ownerId: id, alias: email.split('@')[0].toLowerCase() } };
  }
  return { get, read, redact: text => text.replaceAll(token, '[redacted]') };
}

export async function verifyBug(bug, ado) {
  const { bug: current } = await reader(ado).read(bug.url);
  requireThat(current.id === bug.id && current.rev === bug.rev && current.ownerId === bug.ownerId && current.alias === bug.alias,
    'ADO Bug revision or signed-in user changed. Review the work item and start a new run.');
}
