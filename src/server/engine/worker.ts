import { asSystem } from '../db.ts';
import { config, isDemo } from '../config.ts';
import { now, refreshClock } from '../clock.ts';
import { dayIn } from '../../shared/dates.ts';
import { cancelDeparted, launchApproved, moveApprovals } from './campaigns.ts';
import { applyOptOuts, findUnclear, sendDue } from './sender.ts';
import { moveGifts, runJobs } from './jobs.ts';
import { addJob } from './notify.ts';
import { applyRetention } from './privacy.ts';
import { setting } from '../settings.ts';

export const health = { lastTick: 0, lastError: null as string | null };

/** One round of work. Each step is safe to repeat, and two workers can run at the same time. */
export async function tick() {
  await refreshClock();
  await asSystem(async (tx) => {
    const day = dayIn(now(), (await setting(tx, 'company')).timezone);
    if ((await setting(tx, 'salesforce')).enabled && !isDemo) await addJob(tx, 'sync', {}, `sync:${now().toISOString().slice(0, 13)}`);
    for (const c of await tx.rows(`select id from campaign where status='active'`)) await addJob(tx, 'evaluate', { campaign: c.id }, `evaluate:${c.id}:${day}`);
  });
  await cancelDeparted();
  await moveApprovals();
  await applyOptOuts();
  await runJobs();
  await launchApproved();
  await findUnclear();
  await sendDue();
  await moveGifts();
  await runJobs();
  await applyRetention();
  health.lastTick = Date.now();
}

export function startWorker() {
  let stopping = false;
  const loop = (async () => {
    while (!stopping) {
      try { await tick(); health.lastError = null; } catch (e: any) { health.lastError = String(e.message); console.error(JSON.stringify({ level: 'error', msg: 'worker round failed', error: e.message })); }
      for (let i = 0; i < config.tickSeconds * 4 && !stopping; i++) await new Promise((r) => setTimeout(r, 250));
    }
  })();
  // A stop waits for the current round, so a normal update does not leave unclear messages.
  return async () => { stopping = true; await loop; };
}
