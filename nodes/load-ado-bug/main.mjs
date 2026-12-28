import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reader } from './ado.mjs';
import { requireThat, runNode } from './workspace.mjs';

const attachment = /^https:\/\/(?:dev\.azure\.com\/onedrive|onedrive\.visualstudio\.com)\/(?:[^/?#\\]+\/)?_apis\/wit\/attachments\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:[?#].*)?$/i;

export async function loadBug(repo, { workspace, bug_url, create_pr: createPr }, dir = process.env.TMPDIR, ado) {
  requireThat(typeof createPr === 'boolean', 'Expected an explicit Draft switch.');
  repo.verify(workspace);
  const client = reader(ado);
  const { bug, item, wit } = await client.read(bug_url);
  const omitted = [];
  const attachments = new Map();
  function collect(url, name) {
    const id = typeof url === 'string' && attachment.exec(url)?.[1];
    if (id) attachments.set(id.toLowerCase(), typeof name === 'string' && /\.(?:log|txt|md|json)$/i.test(name));
    else omitted.push('Unrecognized attachment link (not followed).');
  }
  function text(value, html = true) {
    if (value == null) return '';
    requireThat(typeof value === 'string', 'Unexpected ADO text field.');
    if (html) {
      for (const match of value.matchAll(/<img\b[^<>]*\bsrc=["']([^"'<>\s]+)["']/gi)) collect(match[1]);
      value = value.replace(/<[^<>]*>/g, ' ');
    }
    const plain = client.redact(value).replaceAll('&nbsp;', ' ')
      .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
      .replace(/https?:\/\/\S+/gi, '[link]').replace(/\b(?:Bearer|Basic)\s+\S+/gi, '[redacted]')
      .replace(/\b(?:password|secret|token|authorization)[ \t]*[:=][^\r\n]*/gi, '[redacted]')
      .replace(/[A-Za-z0-9+_-]{60,}/g, '[redacted]').trim();
    if (plain.length > 24_000) omitted.push('Text shortened to 24,000 characters.');
    return plain.slice(0, 24_000);
  }
  const f = item.fields;
  const info = {
    title: text(f['System.Title']), state: text(f['System.State']), area: text(f['System.AreaPath']), tags: text(f['System.Tags']),
    description: text(f['System.Description']), repro: text(f['Microsoft.VSTS.TCM.ReproSteps']),
    acceptance: text(f['Microsoft.VSTS.Common.AcceptanceCriteria'])
  };
  const discussion = await client.get(`${wit}/workitems/${bug.id}/comments?$top=10&order=desc&api-version=7.1-preview.4`, 512 * 1024, true);
  if (discussion.unavailable) omitted.push(`Comments unavailable: ${discussion.unavailable}.`);
  else {
    requireThat(Array.isArray(discussion.comments), 'Invalid ADO comments response.');
    info.comments = discussion.comments.slice(0, 10).map(c => ({ id: c.id, text: text(c.text) }));
    if (discussion.continuationToken || discussion.totalCount > 10) omitted.push('Only the latest ten comments are included.');
  }
  for (const relation of item.relations ?? []) if (relation.rel === 'AttachedFile') collect(relation.url, relation.attributes?.name);
  const files = [];
  info.attachments = [];
  if (attachments.size > 4) omitted.push('Only the first four attachment references are checked.');
  for (const [id, isText] of [...attachments].slice(0, 4)) {
    const result = await client.get(`${wit}/attachments/${id}?api-version=7.1`, 2 * 1024 * 1024, true);
    if (result.unavailable) {
      omitted.push(`Attachment unavailable: ${result.unavailable}.`);
      continue;
    }
    const signature = result.bytes.subarray(0, 8).toString('hex');
    const type = signature === '89504e470d0a1a0a' ? 'png' : signature.startsWith('ffd8ff') ? 'jpeg' : null;
    if (!type) {
      if (isText && isUtf8(result.bytes) && !result.bytes.includes(0)) info.attachments.push(text(result.bytes.toString('utf8'), false));
      else omitted.push('Unsupported attachment. Only PNG, JPEG and selected text files are included.');
      continue;
    }
    const path = join(dir, `screenshot-${files.length + 1}.${type}`);
    writeFileSync(path, result.bytes, { flag: 'wx', mode: 0o600 });
    files.push({ path, mediaType: `image/${type}` });
  }
  bug.symptom = { title: info.title.slice(0, 500), description: info.description.slice(0, 3000),
    repro: info.repro.slice(0, 3000), acceptance: info.acceptance.slice(0, 3000) };
  const record = { workspace, bug, createPr };
  record.id = createHash('sha256').update(JSON.stringify(record)).digest('hex');
  const path = join(dir, 'ado-bug.json');
  writeFileSync(path, JSON.stringify({ ...record, info, omitted }), { flag: 'wx', mode: 0o600 });
  files.unshift({ path, mediaType: 'application/json' });
  repo.verify(workspace);
  return { record, code: { repository: workspace.repository, sha: workspace.sha }, files,
    summary: `ADO Bug ${bug.id}, revision ${bug.rev}. ${files.length - 1} images, ${omitted.length} evidence limitations.` };
}

if (import.meta.main) await runNode(loadBug);
