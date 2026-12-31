import { owner } from './setup.ts';
import { beforeAll, describe, expect, test } from 'vitest';
import { asStaff, asSurvey, asSystem } from '../src/server/db.ts';
import { seed } from '../src/server/demo/seed.ts';
import { moveClock, now } from '../src/server/clock.ts';
import { tick } from '../src/server/engine/worker.ts';
import * as C from '../src/server/engine/campaigns.ts';
import * as R from '../src/server/engine/respond.ts';
import { surveyToken, unsubscribeToken } from '../src/server/crypto.ts';
import { applyMailEvent } from '../src/server/engine/sender.ts';
import { campaignReport, csvCell, reportCsv } from '../src/server/engine/report.ts';
import { listQuotes, recordUse } from '../src/server/engine/quotes.ts';
import { deletePerson, exportPerson } from '../src/server/engine/privacy.ts';
import { applyBatch, readFile } from '../src/server/engine/import.ts';
import { addDays, dayIn } from '../src/shared/dates.ts';

let s: Awaited<ReturnType<typeof seed>>, U: Record<string, string>;
const one = (sql: string, v?: unknown[]) => asSystem((tx) => tx.one(sql, v)) as Promise<any>;
const all = (sql: string, v?: unknown[]) => asSystem((tx) => tx.rows(sql, v));
const DAY = 864e5;
/** Runs the worker once for each day, so messages go out in every time zone. */
const days = async (n: number) => { for (let k = 0; k < n; k++) { await moveClock(DAY); await tick(); } };
beforeAll(async () => {
  // The tests start on a Wednesday at 15:00 UTC, so the day of the week does not change the result.
  const d = new Date(); d.setUTCHours(15, 0, 0, 0); while (d.getUTCDay() !== 3 || +d < Date.now()) d.setUTCDate(d.getUTCDate() + 1);
  await moveClock(+d - Date.now());
  s = await seed({ active: true }); U = Object.fromEntries(Object.entries(s.users).map(([k, v]) => [k.split('@')[0], v])); await tick(); });

describe('eligibility and approval', () => {
  test('each customer is in, out or on the list to fix', async () => {
    const r = await all(`select outcome, count(*) as n from eligibility_result group by 1 order by 1`);
    expect(Object.fromEntries(r.map((x) => [x.outcome, x.n]))).toEqual({ in: 40, missing: 5, out: 15 });
    expect((await one(`select count(*) as n from enrollment`)).n).toBe(40);
  });
  test('someone at two customers is on one list only', async () => {
    const r = await all(`select ep.included, ep.excluded_reason from enrollment_person ep join person p on p.id=ep.person_id where p.email like 'priya.shared%' order by 1`);
    expect(r).toEqual([{ included: false, excluded_reason: 'already_in_campaign' }, { included: true, excluded_reason: null }]);
  });
  test('nothing goes out before a person approves', async () => {
    await moveClock(3 * DAY); await tick();
    expect((await one('select count(*) as n from send')).n).toBe(0);
  });
  test('a poor relationship can hold but not decline, and holds have limits', async () => {
    const e = await one(`select e.* from enrollment e where approver_id=$1 order by id limit 1`, [U.sam]);
    const today = dayIn(now(), 'America/New_York');
    await expect(C.decide(U.sam, e.id, { choice: 'decline', reason: 'poor_relationship' })).rejects.toThrow(/cannot decline/);
    await expect(C.decide(U.sam, e.id, { choice: 'hold', reason: 'poor_relationship', until: addDays(today, 61) })).rejects.toThrow(/at most 60/);
    await C.decide(U.sam, e.id, { choice: 'hold', reason: 'poor_relationship', until: addDays(today, 2) });
    await moveClock(2 * DAY); await tick();
    expect((await one('select status from enrollment where id=$1', [e.id])).status).toBe('awaiting');
    await C.decide(U.sam, e.id, { choice: 'hold', reason: 'open_incident', until: addDays(today, 9) });
    await expect(C.decide(U.sam, e.id, { choice: 'hold', reason: 'open_incident', until: addDays(today, 9) })).rejects.toThrow(/limit/);
  });
  test('one lead cannot see or decide for the customers of another lead', async () => {
    const e = await one(`select e.id from enrollment e join account a on a.id=e.account_id where a.lead_id=$1 limit 1`, [U.noor]);
    await expect(C.decide(U.teo, e.id, { choice: 'approve' })).rejects.toThrow(/access/);
    const seen = await asStaff(U.teo, (tx) => tx.rows('select distinct lead_id from account'));
    expect(seen.map((x) => x.lead_id)).toEqual([U.teo]);
  });
  test('no reply passes the decision to the delegate and then the manager, and never approves', async () => {
    const e = await one(`select e.id from enrollment e join account a on a.id=e.account_id where a.lead_id=$1 and e.status='awaiting' and e.hold_count=0 limit 1`, [U.sam]);
    await moveClock(3 * DAY); await tick();
    expect(await one('select approver_id, status, escalation from enrollment where id=$1', [e.id])).toEqual({ approver_id: U.noor, status: 'awaiting', escalation: 1 });
    await moveClock(5.1 * DAY); await tick();
    expect(await one('select approver_id, status, escalation from enrollment where id=$1', [e.id])).toEqual({ approver_id: U.jules, status: 'awaiting', escalation: 2 });
    expect((await one('select count(*) as n from invitation')).n).toBe(0);
  });
  test('approval needs a leader and a user, or a written reason', async () => {
    const e = await one(`select e.id from enrollment e join account a on a.id=e.account_id where a.lead_id=$1 and e.status='awaiting' and not exists (select 1 from enrollment_person p where p.enrollment_id=e.id and p.audience is null)
      and (select count(*) from enrollment_person p where p.enrollment_id=e.id and included and audience='leader')=1 limit 1`, [U.noor]);
    const p = await one(`select person_id from enrollment_person where enrollment_id=$1 and audience='leader'`, [e.id]);
    await C.removePerson(U.noor, e.id, p.person_id, 'on_leave');
    await expect(C.decide(U.noor, e.id, { choice: 'approve' })).rejects.toThrow(/No leader/);
    await C.decide(U.noor, e.id, { choice: 'approve', coverageNote: 'The sponsor is on leave until March.' });
  });
});

describe('sending and answering', () => {
  beforeAll(async () => {
    for (const e of await all(`select id, account_id from enrollment where status='awaiting'`)) {
      for (const p of await all('select person_id from enrollment_person where enrollment_id=$1 and audience is null', [e.id])) await C.markPerson(U.mara, e.id, p.person_id, 'user');
      await C.decide(U.mara, e.id, { choice: 'approve', coverageNote: 'Checked by the campaign owner.' });
    }
    await tick();
  });
  const invite = async (n: number, audience = 'leader') => (await all(`select i.id, i.person_id, i.account_id from invitation i where i.audience=$1 and i.status='active' order by i.id offset $2 limit 1`, [audience, n]))[0];
  test('the first email waits for the heads-up or its cut-off date', async () => {
    expect((await one('select count(*) as n from invitation')).n).toBe(0);
    const e = await one(`select e.id, a.lead_id from enrollment e join account a on a.id=e.account_id where e.status='approved' limit 1`);
    await C.markHeadsup(e.lead_id, e.id, 'call'); await tick();
    expect(await all('select distinct enrollment_id from invitation')).toEqual([{ enrollment_id: e.id }]);
    await days(9);
    expect((await one(`select count(*) as n from send where step=1 and status='sent'`)).n).toBeGreaterThan(70);
  });
  test('opening the link many times changes nothing that a report uses', async () => {
    const i = await invite(0), before = await one('select status, viewed_at from invitation where id=$1', [i.id]);
    const id = await R.findInvitation(surveyToken(i.id));
    for (let k = 0; k < 5; k++) await R.countRequest(id);
    expect(await one('select status, viewed_at from invitation where id=$1', [i.id])).toEqual(before);
    expect(await one('select 1 as x from response where invitation_id=$1', [i.id])).toBeUndefined();
  });
  let key = '', first: any;
  test('a survey saves as the person goes and belongs to one browser', async () => {
    first = await invite(1);
    const o: any = await R.open(first.id, undefined); key = o.key;
    expect(o.survey.questions.length).toBe(5);
    expect(await R.open(first.id, undefined)).toEqual({ needsCode: true });
    expect(await R.open(first.id, 'wrong')).toEqual({ needsCode: true });
    await R.saveAnswer(first.id, key, 'recommend', 3);
    await R.saveAnswer(first.id, key, 'improve_first', 'The sync has been down since Monday.');
    await expect(R.saveAnswer(first.id, key, 'recommend', 44)).rejects.toThrow(/fit/);
    await expect(R.submit(first.id, key)).rejects.toThrow(/still need/);
    expect((await R.open(first.id, key) as any).answers.recommend).toBe(3);
  });
  test('a code opens saved answers in another browser, and five wrong tries lock it', async () => {
    const code = await R.requestCode(first.id);
    await expect(R.useCode(first.id, code === '000000' ? '111111' : '000000')).rejects.toThrow(/wrong/);
    key = await R.useCode(first.id, code);
    await expect(R.useCode(first.id, code)).rejects.toThrow();
    const c2 = await R.requestCode(first.id);
    for (let k = 0; k < 5; k++) await R.useCode(first.id, 'x').catch(() => {});
    await expect(R.useCode(first.id, c2)).rejects.toThrow();
  });
  test('answers on an abandoned path are kept but not counted, and one submission counts', async () => {
    await R.saveAnswer(first.id, key, 'recommend', 8);
    await R.saveAnswer(first.id, key, 'value', 4);
    await R.saveAnswer(first.id, key, 'words', 'The reports are great.');
    await Promise.all([R.submit(first.id, key), R.submit(first.id, key)]);
    expect((await all(`select question_id from answer a join response r on r.id=a.response_id where r.invitation_id=$1 and not on_path`, [first.id])).map((x) => x.question_id)).toEqual(['improve_first']);
    expect((await one(`select count(*) as n from history where action='survey.submitted' and entity_id=$1`, [first.id])).n).toBe(1);
    await expect(R.saveAnswer(first.id, key, 'recommend', 0)).rejects.toThrow(/already/);
    await tick();
    expect((await one('select count(*) as n from alert al join response r on r.id=al.response_id where r.invitation_id=$1', [first.id])).n).toBe(0);
    expect((await one(`select count(*) as n from send where invitation_id=$1 and status='scheduled'`, [first.id])).n).toBe(0);
  });
  test('a quote needs the person and the contract', async () => {
    await R.setQuote(first.id, key, 'words', { words: true, name: true, title: false, company: true });
    const get = async () => (await asStaff(U.mara, (tx) => listQuotes(tx)))[0];
    let q = await get();
    expect(q).toMatchObject({ usable: false, publicity: 'unknown' });
    await expect(asStaff(U.mara, (tx) => recordUse(tx, U.mara, q.id, 'Website'))).rejects.toThrow(/Nobody has checked/);
    const set = (p: string) => all('update account_policy set publicity=$2 where account_id=$1', [first.account_id, p]);
    for (const p of ['needs_approval', 'prohibited']) { await set(p); expect((await get()).usable).toBe(false); }
    await set('allowed'); expect((await get()).usable).toBe(true);
    await asStaff(U.mara, (tx) => recordUse(tx, U.mara, q.id, 'Website'));
    await R.setQuote(first.id, key, 'words', { words: false, name: false, title: false, company: false });
    q = await get();
    expect(q.usable).toBe(false); expect(q.text).toBeNull(); expect(q.uses.length).toBe(1);
  });
  test('the gift is one per invitation and waits when the reply looks odd', async () => {
    await R.chooseGift(first.id, key, 'donate');
    await expect(R.chooseGift(first.id, key, 'accept')).rejects.toThrow(/already/);
    await tick();
    expect((await one('select status, detail from reward where invitation_id=$1', [first.id])).status).toBe('review'); // The test answers within seconds.
    await all('update response set flag_cleared_by=$2 where invitation_id=$1', [first.id, U.mara]);
    await tick();
    expect((await one('select status from reward where invitation_id=$1', [first.id])).status).toBe('sent');
  });
  test('a low score alerts the owner at once, and an angry comment alerts with the exact words', async () => {
    const i = await invite(0, 'user');
    const { key: k }: any = await R.open(i.id, undefined);
    for (const [q, v] of [['recommend', 2], ['how_often', 'daily'], ['ease', 3], ['words', 'If this does not improve we will not renew in the spring.']] as const) await R.saveAnswer(i.id, k, q, v);
    await R.submit(i.id, k); await tick();
    const a = await all(`select al.kind, al.category, al.quoted, al.owner_id, a.lead_id from alert al join response r on r.id=al.response_id join account a on a.id=al.account_id where r.invitation_id=$1 order by kind`, [i.id]);
    expect(a.map((x) => [x.kind, x.category, x.quoted])).toEqual([['comment', 'leaving', 'not renew in the spring'], ['low_score', 'low_score', '2']]);
    expect(a.every((x) => x.owner_id === x.lead_id)).toBe(true);
    await moveClock(2.1 * DAY); await tick();
    expect((await one(`select count(*) as n from notice where unique_key like 'alert:%:overdue'`)).n).toBe(2);
  });
  test('a person who leaves after a low score also raises an alert', async () => {
    const i = await invite(3, 'user'); const { key: k }: any = await R.open(i.id, undefined);
    await R.saveAnswer(i.id, k, 'recommend', 0); await tick();
    const n = () => one('select count(*) as n from alert al join response r on r.id=al.response_id where r.invitation_id=$1', [i.id]);
    expect((await n()).n).toBe(0); await moveClock(2 * 36e5); await tick(); expect((await n()).n).toBe(1);
  });
  test('an opt-out stops the messages in every campaign', async () => {
    const i = await invite(4, 'user');
    // The person can have a second message from before the opt-out. Only a later message is a fault.
    const before = now();
    await R.optOut(await R.findUnsubscribe(unsubscribeToken(i.id)), 'mail_program');
    await R.optOut(i.id, 'mail_program');
    await days(8);
    expect((await one(`select count(*) as n from send where invitation_id=$1 and (status='scheduled' or sent_at > $2)`, [i.id, before])).n).toBe(0);
    expect(await C.isOptedOut({ one, rows: all, count: async () => 0 } as any, (await one('select email from person where id=$1', [i.person_id])).email, null)).toBe(true);
  });
  test('a bounce stops the messages and asks the lead for a replacement, who then gets the survey', async () => {
    const x = await one(`select s.id, s.invitation_id, i.enrollment_id, i.account_id, a.lead_id from send s join invitation i on i.id=s.invitation_id join account a on a.id=i.account_id where s.status='sent' and i.status='active' and not exists (select 1 from response r where r.invitation_id=i.id) limit 1`);
    for (let k = 0; k < 2; k++) await applyMailEvent({ type: 'bounced', permanent: true, sendId: x.id, providerId: null });
    expect((await one('select stop_reason from invitation where id=$1', [x.invitation_id])).stop_reason).toBe('address_bounced');
    expect((await one('select user_id from notice where unique_key=$1', [`bounce:${x.id}`])).user_id).toBe(x.lead_id);
    await C.addPerson(x.lead_id, x.enrollment_id, { email: 'new.person@example.test', name: 'New Person', audience: 'user' });
    await days(4);
    expect((await one(`select count(*) as n from send s join invitation i on i.id=s.invitation_id join person p on p.id=i.person_id where p.email='new.person@example.test' and s.status='sent'`)).n).toBe(1);
  });
  test('a customer who leaves gets no more messages, and a new lead gets the open work', async () => {
    const i = await one(`select i.account_id, a.external_id, a.name, a.lead_id from invitation i join account a on a.id=i.account_id join send s on s.invitation_id=i.id where s.status='scheduled' limit 1`);
    await all(`update account set status='Former customer' where id=$1`, [i.account_id]); await tick();
    expect((await one(`select count(*) as n from send where account_id=$1 and status='scheduled'`, [i.account_id])).n).toBe(0);
    await all(`update alert set escalated_at=null`);
    const al = await one(`select al.id, al.account_id, a.lead_id from alert al join account a on a.id=al.account_id where al.status='open' and al.escalated_at is null limit 1`);
    const to = al.lead_id === U.teo ? U.noor : U.teo;
    await all('update account set lead_id=$2 where id=$1', [al.account_id, to]); await tick();
    expect((await one('select owner_id from alert where id=$1', [al.id])).owner_id).toBe(to);
  });
  test('the report counts, separates groups and hides small scores', async () => {
    const r = await asStaff(U.mara, (tx) => campaignReport(tx, s.campaign));
    expect(r.coverage.eligible).toBe(40); expect(r.coverage.finished).toBe(2); expect(r.coverage.started).toBe(3);
    expect(r.scores.user.score).toBeNull(); expect(r.scores.user.n).toBe(2);
    const lead = await asStaff(U.sam, (tx) => campaignReport(tx, s.campaign));
    expect(lead.accounts.length).toBeLessThan(20);
    expect(r.leads.find((l: any) => l.lead === 'Sam Petrov')).toMatchObject({ poor_relationship_holds: 1, holds: 2 });
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`); expect(csvCell('-5')).toBe('-5'); expect(csvCell('-cmd')).toBe("'-cmd");
    expect(await asStaff(U.mara, (tx) => reportCsv(tx, s.campaign))).toContain('The reports are great.');
  });
  test('one person can be exported and deleted, and never comes back', async () => {
    const email = (await one('select email from person where id=$1', [first.person_id])).email;
    const x = await exportPerson(first.person_id);
    expect(x.answers.length).toBe(4); expect(x.gifts.length).toBe(1);
    expect(await deletePerson(first.person_id, { kind: 'staff', id: U.robin })).toEqual({ quoteWasUsedIn: ['Website'] });
    const dump = JSON.stringify([await all('select * from history'), await all('select * from answer'), await all('select * from job'), await all('select * from captured_mail'), await all('select * from opt_out'), await all('select * from notice')]);
    expect(dump).not.toContain(email); expect(dump).not.toContain('The reports are great');
    const acc = await one('select external_id, name from account where id=$1', [first.account_id]);
    await applyBatch(readFile(`account_id,account_name,contact_name,contact_email\n${acc.external_id},${acc.name},Back Again,${email}\n`), { kind: 'system' });
    expect(await one('select 1 as x from person where email=$1', [email])).toBeUndefined();
  });
});

describe('limits in the database', () => {
  test('a survey page can reach its own invitation only', async () => {
    const [a, b] = await all(`select id, account_id from invitation limit 2`);
    await asSurvey(a.id, async (tx) => {
      for (const t of ['invitation', 'person', 'account']) expect((await tx.rows(`select * from ${t}`)).length, t).toBe(1);
      expect(await tx.count(`update invitation set status='stopped' where id=$1`, [b.id])).toBe(0);
    });
    await asSurvey(null, async (tx) => expect(await tx.rows('select * from invitation')).toEqual([]));
    for (const sql of ['select * from history', 'select * from alert', 'select * from secret', 'select * from app_user', 'select * from opt_out', `insert into reward(invitation_id,account_id,campaign_id,person_id,status,amount_cents,currency,order_key,updated_at) select id,account_id,campaign_id,person_id,'accepted',99999,'USD','x',now() from invitation`])
      await expect(asSurvey(a.id, (tx) => tx.rows(sql)), sql).rejects.toThrow(/permission denied/);
    await expect(asSurvey(a.id, (tx) => tx.rows(`insert into job(kind,payload) values ('response_submitted',$1)`, [JSON.stringify({ invitation: b.id })]))).rejects.toThrow(/row-level/);
  });
  test('staff limits hold without the screens', async () => {
    const other = (await one('select id from account where lead_id=$1 limit 1', [U.noor])).id;
    await asStaff(U.teo, async (tx) => {
      for (const t of ['enrollment', 'response', 'alert', 'reward', 'account_policy']) expect((await tx.rows(`select 1 from ${t} where account_id=$1`, [other])).length, t).toBe(0);
      expect(await tx.rows('select * from history')).toEqual([]);
      expect(await tx.count(`update app_user set role='administrator' where id=$1`, [U.teo])).toBe(0);
    });
    await expect(asStaff(U.teo, (tx) => tx.rows('select * from session'))).rejects.toThrow(/permission denied/);
    await expect(asStaff(U.teo, (tx) => tx.rows(`insert into history(at,actor_kind,actor_id,action) values (now(),'staff',$1,'x.y')`, [U.mara]))).rejects.toThrow(/row-level/);
    await all('update app_user set active=false where id=$1', [U.teo]);
    expect(await asStaff(U.teo, (tx) => tx.rows('select * from account'))).toEqual([]);
    await all('update app_user set active=true where id=$1', [U.teo]);
  });
  test('history accepts new rows only, and refuses names and addresses', async () => {
    await expect(all('delete from history')).rejects.toThrow(/permission denied/);
    const o = await owner(); await expect(o.query('update history set action=$1', ['a.b'])).rejects.toThrow(/only accepts new rows/); await o.end();
    for (const bad of ['Ada Costa', 'ada@x.test']) await expect(all(`insert into history(at,actor_kind,action,detail) values (now(),'system','a.b',$1)`, [JSON.stringify({ x: bad })])).rejects.toThrow(/check constraint/);
  });
  test('a published survey cannot change', async () => { await expect(all(`update survey_version set definition='{}'`)).rejects.toThrow(/cannot change/); });
});
