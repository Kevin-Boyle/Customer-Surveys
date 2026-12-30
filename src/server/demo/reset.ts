import pg from 'pg';
import { config, isDemo } from '../config.ts';
import { asSystem } from '../db.ts';
import { moveClock, now, refreshClock } from '../clock.ts';
import { saveSetting } from '../settings.ts';
import { seed } from './seed.ts';
import { tick } from '../engine/worker.ts';
import { answerSome } from './play.ts';
import * as C from '../engine/campaigns.ts';
import { record } from '../history.ts';
import { addDays, dayIn } from '../../shared/dates.ts';

/** Empties the demo database and builds the starting point again. It refuses to run outside demo mode. */
export async function resetDemo() {
  if (!isDemo || !config.ownerDatabaseUrl) throw new Error('Only the demo can reset its data.');
  const c = new pg.Client({ connectionString: config.ownerDatabaseUrl });
  await c.connect();
  try {
    const t = (await c.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname='public' and tablename<>'schema_migration'`)).rows[0].t;
    await c.query(`truncate ${t} restart identity cascade`);
  } finally { await c.end(); }
  await refreshClock();
  const s = await seed({ active: true, split: true });
  await playStart(s.campaigns, s.users);
  await asSystem((tx) => saveSetting(tx, 'demo', { nextReset: config.demoResetHours ? new Date(Date.now() + config.demoResetHours * 36e5).toISOString() : '' }));
}

/** Plays the first three weeks, and leaves some work open for the visitor. */
async function playStart(campaigns: string[], u: Record<string, string>) {
  await tick();
  const list = await asSystem((tx) => tx.rows(`select e.id, a.lead_id from enrollment e join account a on a.id=e.account_id where e.campaign_id = any($1) order by a.external_id, e.campaign_id`, [campaigns]));
  const today = dayIn(now(), 'America/New_York');
  for (const [n, e] of list.entries()) {
    // The two campaigns of one customer get the same decision.
    const i = Math.floor(n / campaigns.length);
    if (i % 8 === 7) continue; // These wait for the visitor.
    for (const p of await asSystem((tx) => tx.rows('select person_id from enrollment_person where enrollment_id=$1 and audience is null', [e.id]))) await C.markPerson(e.lead_id, e.id, p.person_id, 'user');
    if (i === 5) { await C.decide(e.lead_id, e.id, { choice: 'hold', reason: 'poor_relationship', until: addDays(today, 40), note: 'They had two outages last month. I meet them in three weeks.' }); continue; }
    if (i === 12) { await C.decide(e.lead_id, e.id, { choice: 'hold', reason: 'renewal_in_progress', until: addDays(today, 30) }); continue; }
    if (i === 20) { await C.decide(e.lead_id, e.id, { choice: 'decline', reason: 'contract_ending', note: 'The contract ends this month.' }); continue; }
    // A customer with nobody to survey in this campaign waits for the visitor.
    if (!(await asSystem((tx) => tx.one('select 1 from enrollment_person where enrollment_id=$1 and included', [e.id])))) continue;
    await C.decide(e.lead_id, e.id, { choice: 'approve', coverageNote: 'Only this group uses the product.' });
    if (i % 3) await C.markHeadsup(e.lead_id, e.id, (['email', 'call', 'meeting'] as const)[i % 3]);
  }
  for (let d = 0; d < 16; d++) { await moveClock(864e5); await tick(); if (d === 3 || d === 9 || d === 14) await answerSome(d === 3 ? 0.5 : 0.4); }
  await asSystem(async (tx) => {
    for (const [i, a] of (await tx.rows('select id from account order by external_id')).entries()) if (i % 2 === 0) await tx.rows(`update account_policy set publicity=$2, publicity_set_by=$3, publicity_set_at=$4 where account_id=$1`, [a.id, ['allowed', 'needs_approval', 'allowed', 'prohibited'][(i / 2) % 4], u['jules@demo.invalid'], now()]);
    // Most early alerts were handled. The newest stay open for the visitor.
    const outcomes = ['resolved', 'plan_agreed', 'plan_agreed', 'customer_leaving'], notes = ['We fixed the cause and I called them the same day.', 'We agreed on weekly calls for a month.', 'Their old tickets are assigned and I send an update every Friday.', 'They move to another tool in spring. We agreed on a clean handover.'];
    const open = await tx.rows(`select id, owner_id, due_at from alert where status='open' order by created_at, id`);
    for (const [i, al] of open.entries()) {
      if (i < open.length - 7) { await tx.rows(`update alert set status='closed', outcome=$2, outcome_note=$3, closed_at=$4, escalated_at=null where id=$1`, [al.id, outcomes[i % 4], notes[i % 4], new Date(Math.min(+now(), +al.due_at - 6 * 36e5))]); await record(tx, { kind: 'staff', id: al.owner_id }, 'alert.closed', al.id, { outcome: outcomes[i % 4] }); }
      else if (i > open.length - 7) await tx.rows('update alert set due_at=$2, escalated_at=null where id=$1', [al.id, new Date(+now() + (i % 3 + 1) * 12 * 36e5)]);
    }
    // One message has an unclear result, so the visitor sees how the tool treats it.
    await tx.rows(`update send set status='unknown', detail='process_stopped', sent_at=null where id=(select s.id from send s where s.status in ('sent','delivered') and not exists (select 1 from response r where r.invitation_id=s.invitation_id) order by s.sent_at desc, s.id limit 1)`);
    // Some gifts are on their way, so the visitor sees a gift that waits and can mark it as delivered.
    await tx.rows(`update reward set status='sent', updated_at=$1 where invitation_id in (select invitation_id from reward where status='delivered' and choice='accept' order by updated_at desc, invitation_id limit 4)`, [now()]);
    // Approvals that nobody answered start again, so the visitor sees them in the lead's own list.
    await tx.rows(`update enrollment e set escalation=0, approver_id=a.lead_id, decide_by=$1 from account a where a.id=e.account_id and e.status='awaiting'`, [new Date(+now() + 4 * 864e5)]);
    await tx.rows('update notice set seen_at=$1 where seen_at is null', [now()]);
  });
}
