import { asSystem, pool } from './db.ts';
import { record, SYSTEM } from './history.ts';

/**
 * Run this once after you restore a backup, before you start the worker.
 * The backup does not know what happened after it was made. A message that was due since then may have left already.
 * This marks those messages as unclear and pauses every campaign, so a person checks before more email goes out.
 */
export async function afterRestore(backupMadeAt: Date) {
  return asSystem(async (tx) => {
    const campaigns = await tx.count(`update campaign set status='paused' where status='active'`);
    const sends = await tx.count(`update send set status='unknown', detail='restored_backup', claimed_at=coalesce(claimed_at, due_at) where (status='scheduled' and due_at <= now()) or status='sending'`);
    await tx.rows('delete from session');
    await record(tx, SYSTEM, 'backup.restored', null, { backup: backupMadeAt.toISOString(), campaigns, sends });
    return { campaigns, sends };
  });
}
if (process.argv[1]?.endsWith('after-restore.ts')) {
  const at = new Date(process.argv[2] ?? '');
  if (isNaN(+at)) { console.error('Give the time of the backup, for example 2026-12-30T12:00:00Z'); process.exit(1); }
  const r = await afterRestore(at);
  console.log(`Paused ${r.campaigns} campaigns and marked ${r.sends} messages as unclear.`);
  await pool.end();
}
