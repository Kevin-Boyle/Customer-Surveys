import type { Tx } from '../db.ts';
import { asSystem } from '../db.ts';
import { now } from '../clock.ts';
import { dayIn } from '../../shared/dates.ts';
import { SYSTEM } from '../history.ts';
import { saveSetting } from '../settings.ts';
import { applyBatch, readFile } from '../engine/import.ts';
import { demoCustomers, LEADER_SURVEY, MESSAGES, STAFF, USER_SURVEY } from './data.ts';
import type { SurveyDefinition } from '../../shared/survey.ts';

async function publish(tx: Tx, name: string, audience: string, def: SurveyDefinition, by: string) {
  const s = (await tx.one('insert into survey(name,audience) values ($1,$2) returning id', [name, audience]))!;
  return (await tx.one('insert into survey_version(survey_id,version,definition,published_at,published_by) values ($1,1,$2,$3,$4) returning id', [s.id, JSON.stringify(def), now(), by]))!.id as string;
}

/** Loads the invented company. `active` starts the campaign at once. */
export async function seed(opts: { active?: boolean } = {}) {
  const ids = await asSystem(async (tx) => {
    const u: Record<string, string> = {};
    for (const s of STAFF) u[s.email] = (await tx.one('insert into app_user(email,name,role,can_approve_quotes,can_approve_gifts) values ($1,$2,$3,$4,$5) returning id', [s.email, s.name, s.role, 'quotes' in s && s.quotes, 'gifts' in s && s.gifts]))!.id;
    for (const s of STAFF) if ('manager' in s) await tx.rows('update app_user set manager_id=$2, delegate_id=$3 where id=$1', [u[s.email], u[s.manager], 'delegate' in s ? u[s.delegate] : null]);
    await saveSetting(tx, 'brand', { companyName: 'Fieldstone Software' });
    await saveSetting(tx, 'company', { minimumReplies: 10, timezone: 'America/New_York' });
    const leader = await publish(tx, 'Leader check-in', 'leader', LEADER_SURVEY, u['mara@demo.invalid']);
    const user = await publish(tx, 'User check-in', 'user', USER_SURVEY, u['mara@demo.invalid']);
    const c = (await tx.one(`insert into campaign(name,status,owner_id,rule,leader_version_id,user_version_id,policy,sender_name,reply_to,gift,created_at,started_at) values ($1,$2,$3,$4,$5,$6,'{}',$7,$8,$9,$10,$10) returning id`,
      ['Five-month check-in', opts.active ? 'active' : 'draft', u['mara@demo.invalid'], JSON.stringify({ type: 'milestone', dateField: 'first_contract_start', months: 5, windowDays: 120, filters: { status: ['Customer'] } }), leader, user,
        'Mara Lindqvist', 'mara@demo.invalid', JSON.stringify({ amountCents: 2500, currency: 'USD', budgetCents: 150000 }), now()]))!.id as string;
    for (const m of MESSAGES) await tx.rows('insert into message_step(campaign_id,position,offset_days,subject,body) values ($1,$2,$3,$4,$5)', [c, m.position, m.offset_days, m.subject, m.body]);
    return { users: u, campaign: c, leader, user };
  });
  await applyBatch(readFile(demoCustomers(dayIn(now(), 'America/New_York'))), SYSTEM);
  return ids;
}
