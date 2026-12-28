import { readFileSync, statSync, writeFileSync } from 'node:fs';

export function routeBug({ context, route }, runId) {
  const files = [context].flat();
  if (!['continue', 'pause'].includes(route) || files.length !== 1 || files[0]?.mediaType !== 'application/json' ||
      statSync(files[0].path).size > 12 * 1024 * 1024) throw new Error('Invalid Bug routing input.');
  const { path, ...kept } = files[0];
  const { phase, plan, report } = JSON.parse(readFileSync(path, 'utf8'));
  if (plan?.workspace?.runId !== runId || !report || !['paused', 'test', 'apply'].includes(phase)) {
    throw new Error('Wrong run or phase for Bug routing.');
  }
  const paused = phase === 'paused';
  if (paused !== (route === 'pause')) return { skip: `Bug ${plan.bug.id}: ${report.decision}` };
  const summary = `Bug ${plan.bug.id}: ${report.decision}. ${report.reason}` +
    (paused ? ` ${report.next} Acknowledge to end without a fix. Start a new run after resolving this.` : '');
  return { context: kept, report, summary };
}

if (import.meta.main) {
  const result = routeBug(JSON.parse(readFileSync(process.env.WF_INPUTS, 'utf8')), process.env.FACTORY_RUN_ID);
  if (result.skip) writeFileSync(process.env.WF_SKIP, result.skip);
  else writeFileSync(process.env.WF_OUTPUTS, JSON.stringify(result));
}
