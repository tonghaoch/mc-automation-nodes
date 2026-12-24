import { command, runNode } from './workspace.mjs';

export function prepare(repo, { workspace }, execute = command) {
  repo.verify(workspace);
  console.log(`Installing ODSP-Web dependencies at ${workspace.sha} with rush install`);
  try {
    execute(repo.dir, 'rush', ['install'], { label: 'rush install', capture: false });
  } catch (error) {
    throw new Error(`${error.message} Check feed sign-in and other Rush operations. Inspect rush install at ${workspace.sha}.`);
  }
  repo.verify(workspace);
  return { workspace };
}

if (import.meta.main) await runNode(prepare);
