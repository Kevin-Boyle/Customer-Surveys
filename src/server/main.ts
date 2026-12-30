import { config, isDemo } from './config.ts';
import { asSystem, pool } from './db.ts';
import { refreshClock } from './clock.ts';
import { migrate } from './migrate.ts';
import { startWorker } from './engine/worker.ts';
import { setting } from './settings.ts';

const log = (msg: string, x: object = {}) => console.log(JSON.stringify({ level: 'info', msg, ...x }));
if (config.ownerDatabaseUrl && isDemo) {
  const applied = await migrate(config.ownerDatabaseUrl, config.databaseUrl, config.databaseCa);
  if (applied.length) log('database updated', { applied });
}
await refreshClock();
let stopWorker = async () => {};
if (isDemo) {
  const { resetDemo } = await import('./demo/reset.ts');
  if (!(await asSystem((tx) => tx.one('select 1 from app_user limit 1')))) { log('loading invented customers'); await resetDemo(); }
  stopWorker = startWorker();
  if (config.demoResetHours) setInterval(async () => {
    const at = (await asSystem((tx) => setting(tx, 'demo'))).nextReset;
    if (!at || Date.parse(at) > Date.now()) return;
    await stopWorker();
    try { await resetDemo(); log('demo data reset'); } catch (e: any) { console.error(JSON.stringify({ level: 'error', msg: 'demo reset failed', error: e.message })); }
    stopWorker = startWorker();
  }, 60_000).unref();
} else if (config.process !== 'web') stopWorker = startWorker();

// The worker also listens, so the platform can check its health. Only the web service gets public traffic.
const { buildApp } = await import('./http/app.ts');
const app = await buildApp();
await app.listen({ port: config.port, host: '0.0.0.0' });
log('Customer Surveys is ready', { address: config.publicUrl, mode: config.mode, process: config.process, version: config.version });
for (const s of ['SIGTERM', 'SIGINT'] as const) process.once(s, async () => { await app.close(); await stopWorker(); await pool.end(); process.exit(0); });
