import type { Tx } from '../db.ts';
import { asStaff, asSystem } from '../db.ts';
import { now } from '../clock.ts';
import { record, SYSTEM, type Actor } from '../history.ts';
import { setting } from '../settings.ts';
import { addressHash, sha256, surveyToken, unsubscribeToken } from '../crypto.ts';
import { addDays, dayIn, hourIn, instantAt, skipWeekend, validZone, type Day } from '../../shared/dates.ts';
import { evaluate, filterMiss, type Rule } from './eligibility.ts';
import { notify } from './notify.ts';

export type Policy = {
  approvalDays: number; maxHoldDays: number; maxHolds: number; recontactDays: number; headsupWaitDays: number;
  linkDays: number; alertHours: number; sendHour: number;
};
export const POLICY: Policy = { approvalDays: 5, maxHoldDays: 60, maxHolds: 2, recontactDays: 90, headsupWaitDays: 5, linkDays: 45, alertHours: 48, sendHour: 9 };
export const HOLD_REASONS = ['poor_relationship', 'open_incident', 'change_of_contact', 'renewal_in_progress', 'other_timing'] as const;
export const DECLINE_REASONS = ['contract_ending', 'legal_dispute', 'asked_not_to_be_surveyed', 'not_a_customer'] as const;
export const REMOVE_REASONS = ['left_company', 'wrong_person', 'on_leave', 'asked_not_to_be_surveyed', 'duplicate'] as const;

export class UserError extends Error { status: number; constructor(message: string, status = 400) { super(message); this.status = status; } }

export async function preview(tx: Tx, rule: Rule) {
  const zone = (await setting(tx, 'company')).timezone;
  const today = dayIn(now(), zone);
  const accounts = await tx.rows('select a.*, u.name as lead_name from account a left join app_user u on u.id=a.lead_id order by a.name');
  return accounts.map((a) => ({ accountId: a.id, name: a.name, lead: a.lead_name, ...evaluate(rule, a, today) }));
}

export async function isOptedOut(tx: Tx, email: string, campaignId: string | null) {
  return !!(await tx.one('select 1 from opt_out where email_hash=$1 and (campaign_id is null or campaign_id=$2)', [addressHash(email), campaignId]));
}

async function exclusionFor(tx: Tx, p: any, campaignId: string, recontactDays: number): Promise<string | null> {
  if (!p.email) return 'no_address';
  if (p.departed) return 'left_company';
  if (p.bounced_at) return 'address_bounced';
  if (p.source_opted_out || (await isOptedOut(tx, p.email, campaignId))) return 'opted_out';
  // Someone at two accounts, or in both groups, gets one invitation.
  if (await tx.one(`select 1 from enrollment_person ep join enrollment e on e.id=ep.enrollment_id
    where ep.person_id=$1 and e.campaign_id=$2 and ep.included and e.status not in ('declined','cancelled')`, [p.id, campaignId])) return 'already_in_campaign';
  if (await tx.one(`select 1 from send s join invitation i on i.id=s.invitation_id where i.person_id=$1 and i.campaign_id<>$2
    and s.status in ('sent','delivered','unknown','sending') and coalesce(s.sent_at, s.claimed_at) > $3::timestamptz - make_interval(days => $4)`, [p.id, campaignId, now(), recontactDays])) return 'surveyed_recently';
  return null;
}

/** Runs the rule for one campaign and starts an approval for each new customer that is due. */
export async function runEligibility(campaignId: string, actor: Actor = SYSTEM) {
  return asSystem(async (tx) => {
    const c = await tx.one(`select * from campaign where id=$1 and status='active' for update`, [campaignId]);
    if (!c) return { in: 0, out: 0, missing: 0, started: 0 };
    const policy: Policy = { ...POLICY, ...c.policy };
    const zone = (await setting(tx, 'company')).timezone;
    const today = dayIn(now(), zone);
    const counts = { in: 0, out: 0, missing: 0, started: 0 };
    const last = new Map((await tx.rows(`select distinct on (account_id) account_id, outcome, reason from eligibility_result where campaign_id=$1 order by account_id, id desc`, [c.id]))
      .map((r) => [r.account_id, r.outcome + r.reason]));
    const enrolled = new Set((await tx.rows('select account_id from enrollment where campaign_id=$1', [c.id])).map((r) => r.account_id));
    for (const a of await tx.rows('select * from account order by external_id')) {
      const r = evaluate(c.rule, a, today);
      counts[r.outcome]++;
      if (last.get(a.id) !== r.outcome + r.reason)
        await tx.rows('insert into eligibility_result(campaign_id,account_id,evaluated_at,outcome,reason,used,due_on,cohort) values ($1,$2,$3,$4,$5,$6,$7,$8)',
          [c.id, a.id, now(), r.outcome, r.reason, JSON.stringify(r.used), r.dueOn, r.cohort]);
      if (r.outcome !== 'in' || enrolled.has(a.id)) continue;
      const approver = c.approval_mode === 'whole_list' ? c.owner_id : a.lead_id;
      const e = (await tx.one(`insert into enrollment(campaign_id,account_id,cohort,due_on,approver_id,decide_by,created_at) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
        [c.id, a.id, r.cohort, r.dueOn, approver, new Date(+now() + policy.approvalDays * 864e5), now()]))!;
      for (const p of await tx.rows(`select p.*, ap.role from account_person ap join person p on p.id=ap.person_id where ap.account_id=$1 and p.deleted_at is null order by p.id`, [a.id])) {
        const why = await exclusionFor(tx, p, c.id, policy.recontactDays);
        // A campaign with one survey leaves out the people of the other group.
        const reason = why ?? (noSurvey(c, p.role) ? 'no_survey' : null);
        await tx.rows('insert into enrollment_person(enrollment_id,person_id,audience,included,excluded_reason) values ($1,$2,$3,$4,$5)',
          [e.id, p.id, p.role, !reason && p.role !== 'neither', reason]);
      }
      await record(tx, actor, 'enrollment.created', e.id, { campaign: c.id, account: a.id, cohort: r.cohort });
      if (c.approval_mode === 'per_account')
        await notify(tx, { user: approver, kind: 'approval', account: a.id, path: `/approvals/${e.id}`, title: `Decide on the survey for ${a.name}`, key: `approval:${e.id}:0` });
      counts.started++;
    }
    if (c.approval_mode === 'whole_list' && counts.started)
      await notify(tx, { user: c.owner_id, kind: 'approval', path: `/campaigns/${c.id}`, title: `Approve the list for ${c.name}`, key: `list:${c.id}:${today}` });
    return counts;
  });
}

const noSurvey = (c: { leader_version_id: string | null; user_version_id: string | null }, audience: string | null) => (audience === 'leader' && !c.leader_version_id) || (audience === 'user' && !c.user_version_id);

async function loadDecidable(tx: Tx, enrollmentId: string) {
  const e = await tx.one(`select e.*, c.policy, c.status as campaign_status, c.owner_id as campaign_owner, c.leader_version_id, c.user_version_id from enrollment e join campaign c on c.id=e.campaign_id where e.id=$1 for update of e`, [enrollmentId]);
  if (!e) throw new UserError('This approval does not exist, or you do not have access to it.', 404);
  if (!['awaiting', 'held'].includes(e.status)) throw new UserError('This account already has a final decision.', 409);
  return { ...e, policy: { ...POLICY, ...e.policy } as Policy };
}

export type Decision =
  | { choice: 'approve'; coverageNote?: string | null }
  | { choice: 'hold'; reason: string; until: Day; note?: string | null }
  | { choice: 'decline'; reason: string; note?: string | null };

export async function decide(userId: string, enrollmentId: string, d: Decision) {
  return asStaff(userId, async (tx) => {
    const e = await loadDecidable(tx, enrollmentId);
    const today = dayIn(now(), (await setting(tx, 'company')).timezone);
    const actor: Actor = { kind: 'staff', id: userId };
    const log = (reason: string | null, note: string | null, until: Day | null) =>
      tx.rows('insert into approval_decision(enrollment_id,account_id,decided_by,decided_at,choice,reason,note,hold_until) values ($1,$2,$3,$4,$5,$6,$7,$8)',
        [e.id, e.account_id, userId, now(), d.choice, reason, note, until]);
    if (d.choice === 'approve') {
      const people = await tx.rows('select audience from enrollment_person where enrollment_id=$1 and included', [e.id]);
      if (!people.length) throw new UserError('Add at least one person to survey, or hold the account.');
      if (people.some((p) => !p.audience)) throw new UserError('Mark each person as a leader, a user or neither before you approve.');
      const note = d.coverageNote?.trim() || null;
      const lacks = ['leader', 'user'].filter((a) => !noSurvey(e, a) && !people.some((p) => p.audience === a));
      if (lacks.length && !note) throw new UserError(`No ${lacks.join(' and no ')} is on the list. Add one, or write why.`);
      await tx.rows(`update enrollment set status='approved', approved_at=$2, coverage_note=$3, hold_until=null where id=$1`, [e.id, now(), note]);
      await log(null, note, null);
    } else if (d.choice === 'hold') {
      if (!(HOLD_REASONS as readonly string[]).includes(d.reason)) throw new UserError('Choose a reason for the hold.');
      if (e.hold_count >= e.policy.maxHolds) throw new UserError(`This account was already held ${e.hold_count} times. That is the limit.`);
      if (d.until <= today) throw new UserError('The hold must end after today.');
      if (d.until > addDays(today, e.policy.maxHoldDays)) throw new UserError(`A hold can last at most ${e.policy.maxHoldDays} days.`);
      await tx.rows(`update enrollment set status='held', hold_until=$2, hold_count=hold_count+1 where id=$1`, [e.id, d.until]);
      await log(d.reason, d.note?.trim() || null, d.until);
    } else {
      if (!(DECLINE_REASONS as readonly string[]).includes(d.reason)) throw new UserError('This reason can hold an account, but it cannot decline one.');
      await tx.rows(`update enrollment set status='declined' where id=$1`, [e.id]);
      await log(d.reason, d.note?.trim() || null, null);
    }
    await record(tx, actor, `approval.${d.choice}`, e.id, { reason: 'reason' in d ? d.reason : null });
  });
}

/** Approves every waiting account in one step. Only a whole-list campaign allows this. */
export async function approveList(userId: string, campaignId: string, note: string) {
  return asStaff(userId, async (tx) => {
    const c = await tx.one('select * from campaign where id=$1', [campaignId]);
    if (!c) throw new UserError('No such campaign.', 404);
    if (c.approval_mode !== 'whole_list') throw new UserError('Each account lead must approve in this campaign.');
    if (!(await tx.one('select is_wide() as ok'))!.ok) throw new UserError('Only a campaign owner can approve the list.', 403);
    const rows = await tx.rows(`update enrollment e set status='approved', approved_at=$2, coverage_note=$3 where campaign_id=$1 and status='awaiting'
      and exists (select 1 from enrollment_person p where p.enrollment_id=e.id and included and audience in ('leader','user')) returning id, account_id`, [campaignId, now(), note.trim() || null]);
    // A person with no mark cannot get a survey. The record shows why.
    await tx.rows(`update enrollment_person set included=false, excluded_reason='not_marked' where audience is null and included and enrollment_id = any($1)`, [rows.map((r) => r.id)]);
    for (const r of rows) {
      await tx.rows(`insert into approval_decision(enrollment_id,account_id,decided_by,decided_at,choice,note) values ($1,$2,$3,$4,'approve',$5)`, [r.id, r.account_id, userId, now(), note.trim() || null]);
      await record(tx, { kind: 'staff', id: userId }, 'approval.approve', r.id, { list: true });
    }
    return rows.length;
  });
}

export async function markPerson(userId: string, enrollmentId: string, personId: string, audience: 'leader' | 'user' | 'neither') {
  return asStaff(userId, async (tx) => {
    const e = await loadDecidable(tx, enrollmentId);
    // The no_survey reason follows the mark. A different reason stays.
    const n = await tx.count(`update enrollment_person set audience=$3, excluded_reason = case when excluded_reason is null or excluded_reason='no_survey' then $4::text else excluded_reason end,
      included = (coalesce(nullif(excluded_reason, 'no_survey'), $4::text) is null and removed_reason is null and $3 <> 'neither') where enrollment_id=$1 and person_id=$2`, [e.id, personId, audience, noSurvey(e, audience) ? 'no_survey' : null]);
    if (!n) throw new UserError('This person is not on the list.', 404);
    await tx.rows(`update account_person set role=$3, marked_by=$4, mark_source='lead' where account_id=$1 and person_id=$2`, [e.account_id, personId, audience, userId]);
    await record(tx, { kind: 'staff', id: userId }, 'person.marked', personId, { enrollment: e.id, audience });
  });
}

export async function removePerson(userId: string, enrollmentId: string, personId: string, reason: string) {
  if (!(REMOVE_REASONS as readonly string[]).includes(reason)) throw new UserError('Choose a reason from the list.');
  return asStaff(userId, async (tx) => {
    const e = await loadDecidable(tx, enrollmentId);
    const n = await tx.count(`update enrollment_person set included=false, removed_reason=$3, removed_by=$4 where enrollment_id=$1 and person_id=$2 and removed_reason is null`, [e.id, personId, reason, userId]);
    if (!n) throw new UserError('This person is not on the list.', 404);
    if (reason === 'left_company') await tx.rows('update person set departed=true where id=$1', [personId]);
    await tx.rows(`insert into approval_decision(enrollment_id,account_id,decided_by,decided_at,choice,reason,person_id) values ($1,$2,$3,$4,'remove_contact',$5,$6)`, [e.id, e.account_id, userId, now(), reason, personId]);
    await record(tx, { kind: 'staff', id: userId }, 'person.removed', personId, { enrollment: e.id, reason });
  });
}

export async function addPerson(userId: string, enrollmentId: string, p: { email: string; name: string; title?: string; audience: 'leader' | 'user' }) {
  const added = await asStaff(userId, async (tx) => {
    const e = await tx.one(`select e.id, e.account_id, e.campaign_id, e.status from enrollment e where e.id=$1 for update`, [enrollmentId]);
    if (!e) throw new UserError('This approval does not exist, or you do not have access to it.', 404);
    if (!['awaiting', 'held', 'approved', 'launched'].includes(e.status)) throw new UserError('This account is closed in this campaign.', 409);
    const pid = (await tx.one('select add_contact($1,$2,$3,$4,$5) as id', [e.account_id, p.email, p.name, p.title ?? null, p.audience]))!.id;
    await record(tx, { kind: 'staff', id: userId }, 'person.added', pid, { enrollment: e.id, audience: p.audience });
    return { e, pid };
  });
  // The opt-out list is private, so the system checks it and stores only a code.
  return asSystem(async (tx) => {
    const c = (await tx.one('select policy, leader_version_id, user_version_id from campaign where id=$1', [added.e.campaign_id]))!;
    const person = await tx.one('select * from person where id=$1', [added.pid]);
    const why = (await exclusionFor(tx, person, added.e.campaign_id, { ...POLICY, ...c.policy }.recontactDays)) ?? (noSurvey(c, p.audience) ? 'no_survey' : null);
    await tx.rows(`insert into enrollment_person(enrollment_id,person_id,audience,included,excluded_reason) values ($1,$2,$3,$4,$5) on conflict do nothing`, [enrollmentId, added.pid, p.audience, !why, why]);
    return { personId: added.pid, excluded: why };
  });
}

export async function markHeadsup(userId: string, enrollmentId: string, channel: string) {
  return asStaff(userId, async (tx) => {
    const n = await tx.count(`update enrollment set headsup_by=$2, headsup_channel=$3, headsup_at=$4 where id=$1 and status='approved' and headsup_at is null`, [enrollmentId, userId, channel, now()]);
    if (!n) throw new UserError('The heads-up is already recorded, or the account is not approved.', 409);
    await record(tx, { kind: 'staff', id: userId }, 'headsup.recorded', enrollmentId, { channel });
  });
}

/** Ends holds, passes late approvals to the next person, and moves open work when an account changes hands. */
export async function moveApprovals() {
  await asSystem(async (tx) => {
    const today = dayIn(now(), (await setting(tx, 'company')).timezone);
    for (const e of await tx.rows(`select e.*, a.lead_id, a.name, c.approval_mode from enrollment e join account a on a.id=e.account_id join campaign c on c.id=e.campaign_id
      where e.status in ('awaiting','approved','held') and e.escalation=0 and c.approval_mode='per_account' and a.lead_id is not null and e.approver_id is distinct from a.lead_id for update of e`)) {
      await tx.rows('update enrollment set approver_id=$2 where id=$1', [e.id, e.lead_id]);
      await record(tx, SYSTEM, 'approval.moved', e.id, { to: e.lead_id });
      if (e.status === 'awaiting') await notify(tx, { user: e.lead_id, kind: 'approval', account: e.account_id, path: `/approvals/${e.id}`, title: `Decide on the survey for ${e.name}`, key: `approval:${e.id}:${e.lead_id}` });
    }
    for (const a of await tx.rows(`update alert al set owner_id=a.lead_id from account a where a.id=al.account_id and al.status='open' and al.escalated_at is null and a.lead_id is not null
      and al.owner_id is distinct from a.lead_id returning al.id, al.account_id, a.lead_id, a.name`))
      await notify(tx, { user: a.lead_id, kind: 'alert', account: a.account_id, path: `/alerts/${a.id}`, title: `Unhappy customer at ${a.name}`, key: `alert:${a.id}:${a.lead_id}` });

    for (const e of await tx.rows(`select e.*, a.name, c.policy, c.owner_id as campaign_owner from enrollment e join account a on a.id=e.account_id join campaign c on c.id=e.campaign_id
      where e.status='held' and e.hold_until <= $1 and c.status='active' for update of e`, [today])) {
      const p: Policy = { ...POLICY, ...e.policy };
      await tx.rows(`update enrollment set status='awaiting', hold_until=null, decide_by=$2 where id=$1`, [e.id, new Date(+now() + p.approvalDays * 864e5)]);
      await record(tx, SYSTEM, 'approval.hold_ended', e.id);
      await notify(tx, { user: e.approver_id, kind: 'approval', account: e.account_id, path: `/approvals/${e.id}`, title: `The hold ended for ${e.name}. Decide again.`, key: `approval:${e.id}:hold${e.hold_count}` });
    }
    for (const e of await tx.rows(`select e.*, a.name, a.lead_id, u.delegate_id, u.manager_id, c.policy, c.owner_id as campaign_owner, c.approval_mode from enrollment e
      join account a on a.id=e.account_id left join app_user u on u.id=a.lead_id join campaign c on c.id=e.campaign_id
      where e.status='awaiting' and e.decide_by <= $1 and e.escalation < 3 and c.status='active' and c.approval_mode='per_account' for update of e`, [now()])) {
      const p: Policy = { ...POLICY, ...e.policy };
      const steps = [e.lead_id, e.delegate_id, e.manager_id, e.campaign_owner];
      let level = e.escalation + 1;
      while (level < 3 && (!steps[level] || steps[level] === e.approver_id)) level++;
      const next = steps[level];
      await tx.rows('update enrollment set escalation=$2, approver_id=$3, decide_by=$4 where id=$1', [e.id, level, next, new Date(+now() + p.approvalDays * 864e5)]);
      await record(tx, SYSTEM, 'approval.passed_on', e.id, { level, to: next });
      await notify(tx, { user: next, kind: 'approval', account: e.account_id, path: `/approvals/${e.id}`, title: `No reply from the account lead. Decide on the survey for ${e.name}.`, key: `approval:${e.id}:level${level}` });
    }
    for (const a of await tx.rows(`select al.*, a.name, u.manager_id, i.campaign_id, c.owner_id as campaign_owner from alert al join account a on a.id=al.account_id left join app_user u on u.id=al.owner_id
      join response r on r.id=al.response_id join invitation i on i.id=r.invitation_id join campaign c on c.id=i.campaign_id
      where al.status='open' and al.escalated_at is null and al.due_at <= $1 for update of al`, [now()])) {
      const to = a.manager_id ?? a.campaign_owner;
      await tx.rows('update alert set escalated_at=$2 where id=$1', [a.id, now()]);
      await record(tx, SYSTEM, 'alert.overdue', a.id, { to });
      await notify(tx, { user: to, kind: 'alert', account: a.account_id, path: `/alerts/${a.id}`, title: `Overdue: unhappy customer at ${a.name}`, key: `alert:${a.id}:overdue` });
    }
  });
}

export function zoneFor(person: { timezone?: string | null }, account: { timezone?: string | null }, company: string) {
  return validZone(person.timezone) ? person.timezone : validZone(account.timezone) ? account.timezone : company;
}
/** The first moment on or after `from` that is a weekday between the send hour and 17:00 for the recipient. */
export function nextSendTime(from: Date, zone: string, sendHour: number): Date {
  const day = dayIn(from, zone), hour = hourIn(from, zone);
  const workday = skipWeekend(day);
  if (workday === day && hour >= sendHour && hour < 17) return from;
  if (workday === day && hour < sendHour) return instantAt(day, sendHour, zone);
  return instantAt(skipWeekend(workday === day ? addDays(day, 1) : workday), sendHour, zone);
}

/** Creates invitations for approved accounts when the heads-up is done or its waiting time ended. */
export async function launchApproved() {
  await asSystem(async (tx) => {
    const company = await setting(tx, 'company');
    for (const e of await tx.rows(`select e.*, c.policy, c.leader_version_id, c.user_version_id, a.timezone as account_zone from enrollment e join campaign c on c.id=e.campaign_id join account a on a.id=e.account_id
      where c.status='active' and (e.status='approved' or (e.status='launched' and exists (select 1 from enrollment_person p where p.enrollment_id=e.id and p.included
        and not exists (select 1 from invitation i where i.campaign_id=e.campaign_id and i.person_id=p.person_id)))) for update of e skip locked`)) {
      const policy: Policy = { ...POLICY, ...e.policy };
      if (!e.headsup_at && +e.approved_at + policy.headsupWaitDays * 864e5 > +now()) continue;
      for (const p of await tx.rows(`select p.*, ep.audience from enrollment_person ep join person p on p.id=ep.person_id where ep.enrollment_id=$1 and ep.included`, [e.id])) {
        const version = p.audience === 'leader' ? e.leader_version_id : p.audience === 'user' ? e.user_version_id : null;
        if (!version) { await tx.rows(`update enrollment_person set included=false, excluded_reason='no_survey' where enrollment_id=$1 and person_id=$2`, [e.id, p.id]); continue; }
        const id = crypto.randomUUID();
        const made = await tx.one(`insert into invitation(id,campaign_id,enrollment_id,account_id,person_id,audience,survey_version_id,token_hash,unsubscribe_hash,expires_at,created_at)
          values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict (campaign_id, person_id) do nothing returning id`,
          [id, e.campaign_id, e.id, e.account_id, p.id, p.audience, version, sha256(surveyToken(id)), sha256(unsubscribeToken(id)), new Date(+now() + policy.linkDays * 864e5), now()]);
        if (!made) continue;
        const due = nextSendTime(now(), zoneFor(p, { timezone: e.account_zone }, company.timezone), policy.sendHour);
        await tx.rows('insert into send(invitation_id,account_id,step,due_at) values ($1,$2,1,$3)', [id, e.account_id, due]);
        await record(tx, SYSTEM, 'invitation.created', id, { enrollment: e.id, audience: p.audience });
      }
      if (e.status === 'approved') {
        await tx.rows(`update enrollment set status='launched' where id=$1`, [e.id]);
        await record(tx, SYSTEM, 'enrollment.launched', e.id, { headsup: !!e.headsup_at });
      }
    }
  });
}

export async function stopInvitation(tx: Tx, invitationId: string, reason: string, actor: Actor = SYSTEM) {
  const n = await tx.count(`update invitation set status='stopped', stop_reason=$2 where id=$1 and status='active'`, [invitationId, reason]);
  await tx.rows(`update send set status='cancelled', detail=$2 where invitation_id=$1 and status='scheduled'`, [invitationId, reason]);
  if (n) await record(tx, actor, 'invitation.stopped', invitationId, { reason });
}

/** Stops the remaining work for customers that no longer pass the campaign filters. */
export async function cancelDeparted() {
  await asSystem(async (tx) => {
    for (const e of await tx.rows(`select e.id, e.campaign_id, c.rule, a.status, a.product, a.region, a.dates, a.lead_id, a.removed_at from enrollment e join campaign c on c.id=e.campaign_id join account a on a.id=e.account_id
      where e.status in ('awaiting','held','approved','launched') and c.status='active'`)) {
      const miss = filterMiss(e.rule.filters, e);
      if (!miss) continue;
      await tx.rows(`update enrollment set status='cancelled', cancel_reason=$2 where id=$1`, [e.id, `${miss.field}_changed`]);
      await record(tx, SYSTEM, 'enrollment.cancelled', e.id, { reason: `${miss.field}_changed` });
      for (const i of await tx.rows('select id from invitation where enrollment_id=$1', [e.id])) await stopInvitation(tx, i.id, 'customer_left');
    }
  });
}
