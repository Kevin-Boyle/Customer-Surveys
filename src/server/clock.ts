import { asSystem } from './db.ts';
import { isDemo } from './config.ts';

let offset = 0;
/** The demo can move its clock forward. A live installation always uses the real time. */
export async function refreshClock() {
  if (!isDemo) return;
  const row = await asSystem((tx) => tx.one(`select value from setting where key='demo_clock'`));
  offset = Number(row?.value?.offsetMs ?? 0);
}
export const now = () => new Date(Date.now() + offset);
export async function moveClock(ms: number) {
  if (!isDemo) throw new Error('Only the demo clock can move.');
  await asSystem((tx) => tx.rows(`insert into setting(key,value) values ('demo_clock', jsonb_build_object('offsetMs',$1::bigint))
    on conflict (key) do update set value = jsonb_build_object('offsetMs', coalesce((setting.value->>'offsetMs')::bigint,0) + $1::bigint)`, [Math.round(ms)]));
  await refreshClock();
}
