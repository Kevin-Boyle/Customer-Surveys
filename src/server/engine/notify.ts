import type { Tx } from '../db.ts';
import { now } from '../clock.ts';

export async function addJob(tx: Tx, kind: string, payload: object, uniqueKey: string | null = null, runAt: Date | null = null) {
  // The queue compares run_at with the application clock, so the demo clock also moves it.
  await tx.rows('insert into job(kind,payload,unique_key,run_at) values ($1,$2,$3,$4) on conflict do nothing', [kind, JSON.stringify(payload), uniqueKey, runAt ?? now()]);
}
/** Tells a staff member once for each key. The notice shows in the tool and goes out by Slack or email. */
export async function notify(tx: Tx, n: { user: string | null; kind: string; account?: string | null; path: string; title: string; key: string }) {
  if (!n.user) return;
  const row = await tx.one(`insert into notice(user_id,kind,account_id,path,title,created_at,unique_key) values ($1,$2,$3,$4,$5,$6,$7)
    on conflict (unique_key) do nothing returning id`, [n.user, n.kind, n.account ?? null, n.path, n.title, now(), n.key]);
  if (row) await addJob(tx, 'notice_deliver', { notice: row.id }, `notice:${row.id}`);
}
