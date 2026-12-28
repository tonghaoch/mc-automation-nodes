import { requireThat } from './workspace.mjs';

export const family = 'ks';

export function checkTargets(repo, { approved: { targets } }, paths, removed) {
  for (const { guid, path } of targets) {
    requireThat(removed.get(path)?.includes(guid), `Skipped or incomplete removal: ${guid}.`);
  }
  const ids = new Set(targets.map(t => t.guid));
  requireThat(!repo.git('grep', '-ilF', ...[...ids].flatMap(id => ['-e', id]), '--', '*.ts', '*.tsx'),
    'Skipped or incomplete removal: an approved GUID remains in TypeScript.');
}

export function describe({ targets }) {
  return {
    title: `Graduation: ${targets.length} ODSP-Web KillSwitch${targets.length === 1 ? '' : 'es'}`,
    lines: targets.map(({ name, guid }) => `- ${name} (${guid})`)
  };
}
