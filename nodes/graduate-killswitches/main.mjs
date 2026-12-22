import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual, stripVTControlCharacters } from 'node:util';
import { command, requireThat, runNode } from './workspace.mjs';
import { parser, scan } from './scan.mjs';
import { publisher } from './publish.mjs';

function projectsAt(repo, sha) {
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

function changed(repo, branch, sha, targets, projectOf) {
  repo.verifyRepo();
  requireThat(repo.branch() === branch && repo.head() === sha, 'Branch or HEAD moved during graduation.');
  requireThat(!repo.git('ls-files', '--others', '--exclude-standard', '-z'), 'Unexpected untracked files.');
  const flags = ['--binary', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames'];
  const paths = repo.git('diff', '--name-only', '--no-renames', '-z', sha).split('\0').filter(Boolean);
  requireThat(paths.length && !repo.git('diff', '--diff-filter=ACRTUXB', '--name-only', sha),
    'Expected tracked edits or deletions from X-Killer.');
  const projects = new Map();
  for (const path of paths) {
    requireThat(/^[\w@./-]+\.tsx?$/.test(path) && !path.startsWith('-'), `Unexpected change: ${path}`);
    const project = projectOf(path);
    projects.set(project.packageName, project.projectFolder);
  }
  repo.git('diff', '--check', sha);
  const text = repo.git('diff', ...flags, sha);
  const removed = text.split('\n').filter(line => line.startsWith('-') && !line.startsWith('---')).join('\n').toLowerCase();
  const ids = new Set(targets.map(t => t.guid));
  for (const id of removed.match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/g) ?? []) {
    requireThat(ids.has(id), `Unexpected GUID removal: ${id}.`);
  }
  for (const { guid, path } of targets) {
    requireThat(paths.includes(path) && removed.includes(guid) &&
      !repo.git('grep', '-ilF', '-e', guid, '--', '*.ts', '*.tsx'), `Skipped or incomplete removal: ${guid}.`);
  }
  return { text, paths, projects, flags };
}

export async function graduate(repo, inputs, dir = process.env.TMPDIR, exec = command, ado) {
  const { candidates, approved_targets: approved, create_pr: createPr } = inputs;
  requireThat(typeof createPr === 'boolean' && candidates?.targets?.length &&
    isDeepStrictEqual(candidates, approved), 'Require approval of the exact, nonempty scan.');
  const { workspace, alias, targets } = approved;
  requireThat(isDeepStrictEqual(scan(repo, workspace, alias), approved), 'Approved targets differ from the current scan.');
  const { sha } = workspace;
  const projectOf = projectsAt(repo, sha);
  const targetProjects = Map.groupBy(targets, t => projectOf(t.path).packageName);
  const publish = createPr ? await publisher(repo, ado) : null;
  const branch = publish?.name ?? `ks-preview/${repo.runId}`;
  const checks = [];
  function rush(...args) {
    const label = `rush ${args.join(' ')}`;
    console.log(label);
    const output = exec(repo.dir, 'rush', args, { label });
    checks.push(label);
    return stripVTControlCharacters(output);
  }
  repo.verify(workspace);
  repo.git('switch', '-c', branch, sha);
  try {
    repo.clean(branch, sha);
    rush('build', '-t', '@msinternal/x-killer');
    repo.clean(branch, sha);
    for (const [project, group] of targetProjects) {
      const ids = group.map(t => t.guid);
      const output = rush('ks-killer', '--id', ids.join(','), '-p', project);
      // The CLI catches errors and prints the count before saving. The manual checks come after save and Prettier.
      const reported = [...output.matchAll(/Test-GridKillSwitch -KillSwitchId "([\da-f-]+)" -Global/gi)]
        .map(match => match[1].toLowerCase());
      requireThat(isDeepStrictEqual(reported.sort(), ids.sort()), `X-Killer did not confirm every approved GUID for ${project}.`);
    }
    const patch = changed(repo, branch, sha, targets, projectOf);
    for (const [name, folder] of patch.projects) {
      const pkg = JSON.parse(repo.git('show', `${sha}:${folder}/package.json`));
      requireThat(pkg.name === name && pkg.scripts?.['_phase:test'], `No verified Rush test phase for ${name}.`);
      rush('build', '-t', name);
      if (pkg.scripts.lint) {
        exec(join(repo.dir, folder), 'rushx', ['lint'], { label: `lint ${name}` });
        checks.push(`lint ${name}`);
      }
      const output = rush('test', '-o', name, '--include-phase-deps', '--verbose');
      const totals = output.split(/\r?\n/).filter(line => /\bTests: /i.test(line));
      requireThat(totals.some(line => /\b[1-9]\d* passed\b/i.test(line)) &&
        !totals.some(line => /\b[1-9]\d* failed\b/i.test(line)), `No clean passing test count reported for ${name}.`);
    }
    requireThat(changed(repo, branch, sha, targets, projectOf).text === patch.text, 'Patch changed during validation.');
    const path = join(dir, 'ks-graduation.patch');
    writeFileSync(path, patch.text, { flag: 'wx' });
    const draft = await publish?.publish(sha, patch, targets, [...patch.projects.keys()]);
    if (draft) {
      repo.clean(branch, draft.head);
      repo.git('switch', 'main');
      repo.clean('main', sha);
    }
    return {
      pr_url: draft?.url ?? '',
      validation_results: { sha, branch, checks, paths: patch.paths, head: draft?.head ?? sha },
      summary: draft ? `Draft: ${draft.url}` : `Patch only. Review the uncommitted changes on ${branch}.`,
      patch: { path, mediaType: 'text/plain' }
    };
  } catch (error) {
    throw new Error(`${error.message} Inspect ${branch}. No automatic cleanup or retry.`);
  }
}

if (import.meta.main) await runNode(graduate);
