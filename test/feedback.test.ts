import './setup.ts';
import { beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { asSystem } from '../src/server/db.ts';
import { seed } from '../src/server/demo/seed.ts';
import { moveClock, now } from '../src/server/clock.ts';
import { tick } from '../src/server/engine/worker.ts';
import * as C from '../src/server/engine/campaigns.ts';

let app: FastifyInstance, s: Awaited<ReturnType<typeof seed>>, U: Record<string, string>;
const all = (sql: string, v?: unknown[]) => asSystem((tx) => tx.rows(sql, v));
let caller = 1;
const go = (o: any) => app.inject({ remoteAddress: `10.1.${caller >> 8}.${caller++ & 255}`, ...o, headers: { 'x-customer-surveys': '1', ...o.headers } });
const signIn = async (who: string) => String((await go({ method: 'POST', url: '/api/auth/demo', payload: { id: U[who] } })).headers['set-cookie']).split(';')[0];
beforeAll(async () => {
  app = await (await import('../src/server/http/app.ts')).buildApp();
  const d = new Date(); d.setUTCHours(15, 0, 0, 0); while (d.getUTCDay() !== 3 || +d < Date.now()) d.setUTCDate(d.getUTCDate() + 1);
  await moveClock(+d - Date.now());
  s = await seed({ active: true, split: true }); U = Object.fromEntries(Object.entries(s.users).map(([k, v]) => [k.split('@')[0], v])); await tick();
});

test('each invented person has a different name', async () => {
  const names = (await all(`select name from person where name <> 'Priya Shared'`)).map((p) => p.name);
  expect(names.length).toBeGreaterThan(120);
  expect(new Set(names).size).toBe(names.length);
});

test('a campaign with one survey leaves out the other group, and a new mark brings a person back', async () => {
  const [leaders, users] = s.campaigns;
  expect((await all(`select 1 from enrollment_person ep join enrollment e on e.id=ep.enrollment_id where e.campaign_id=$1 and ep.audience='user' and (ep.included or ep.excluded_reason is null)`, [leaders])).length).toBe(0);
  expect((await all(`select 1 from enrollment_person ep join enrollment e on e.id=ep.enrollment_id where e.campaign_id=$1 and ep.audience='leader' and ep.included`, [users])).length).toBe(0);
  const e = (await all(`select e.id, a.lead_id, (select person_id from enrollment_person p where p.enrollment_id=e.id and p.excluded_reason='no_survey' limit 1) as person from enrollment e join account a on a.id=e.account_id
    where e.campaign_id=$1 and not exists (select 1 from enrollment_person p where p.enrollment_id=e.id and p.audience is null)
      and exists (select 1 from enrollment_person p where p.enrollment_id=e.id and p.excluded_reason='no_survey') and exists (select 1 from enrollment_person p where p.enrollment_id=e.id and p.included) order by a.external_id limit 1`, [leaders]))[0];
  // The list has a leader, so the lead does not have to write why no user is on it.
  await C.markPerson(e.lead_id, e.id, e.person, 'leader');
  expect((await all('select included, excluded_reason from enrollment_person where enrollment_id=$1 and person_id=$2', [e.id, e.person]))[0]).toEqual({ included: true, excluded_reason: null });
  await C.markPerson(e.lead_id, e.id, e.person, 'user');
  expect((await all('select included, excluded_reason from enrollment_person where enrollment_id=$1 and person_id=$2', [e.id, e.person]))[0]).toEqual({ included: false, excluded_reason: 'no_survey' });
  await C.decide(e.lead_id, e.id, { choice: 'approve' }); await C.markHeadsup(e.lead_id, e.id, 'call');
  await moveClock(864e5); await tick();
  const sent = await all(`select i.audience from invitation i where i.enrollment_id=$1`, [e.id]);
  expect(sent.length).toBeGreaterThan(0);
  expect(sent.every((i) => i.audience === 'leader')).toBe(true);
});

test('a campaign owner can move a planned message, and nobody can move a message that left', async () => {
  const mara = await signIn('mara'), sam = await signIn('sam');
  const planned = (await all(`select id from send where status='scheduled' limit 1`))[0], left = (await all(`select id from send where status in ('sent','delivered') limit 1`))[0];
  const at = new Date(+now() + 2 * 864e5).toISOString();
  expect((await go({ method: 'POST', url: `/api/sends/${planned.id}/reschedule`, payload: { at }, headers: { cookie: sam } })).statusCode).toBe(403);
  expect((await go({ method: 'POST', url: `/api/sends/${planned.id}/reschedule`, payload: { at: new Date(+now() - 864e5).toISOString() }, headers: { cookie: mara } })).statusCode).toBe(400);
  expect((await go({ method: 'POST', url: `/api/sends/${planned.id}/reschedule`, payload: { at }, headers: { cookie: mara } })).statusCode).toBe(200);
  expect((await all('select due_at from send where id=$1', [planned.id]))[0].due_at.toISOString()).toBe(at);
  expect((await all(`select 1 from history where action='send.rescheduled' and entity_id=$1`, [planned.id])).length).toBe(1);
  expect((await go({ method: 'POST', url: `/api/sends/${left.id}/reschedule`, payload: { at }, headers: { cookie: mara } })).statusCode).toBe(409);
});

test('a person with the gift permission can mark a sent gift as delivered', async () => {
  const i = (await all(`select i.id, i.account_id, i.campaign_id, i.person_id from invitation i limit 1`))[0];
  await all(`insert into response(invitation_id, status, opened_at) values ($1,'submitted',$2) on conflict do nothing`, [i.id, now()]).catch(() => null);
  await all(`insert into reward(invitation_id, account_id, campaign_id, person_id, status, amount_cents, currency, order_key, updated_at) values ($1,$2,$3,$4,'sent',2500,'USD',$5,$6)`, [i.id, i.account_id, i.campaign_id, i.person_id, 'k-' + i.id, now()]);
  const mara = await signIn('mara'), jules = await signIn('jules');
  expect((await go({ method: 'POST', url: `/api/gifts/${i.id}/delivered`, payload: {}, headers: { cookie: jules } })).statusCode).toBe(403);
  expect((await go({ method: 'POST', url: `/api/gifts/${i.id}/delivered`, payload: {}, headers: { cookie: mara } })).statusCode).toBe(200);
  expect((await all('select status from reward where invitation_id=$1', [i.id]))[0].status).toBe('delivered');
  expect((await go({ method: 'POST', url: `/api/gifts/${i.id}/delivered`, payload: {}, headers: { cookie: mara } })).statusCode).toBe(409);
});

test('a draft can have no survey, but it cannot start without one', async () => {
  const mara = await signIn('mara');
  const body = { name: 'Draft', rule: { type: 'everyone', filters: { status: [], product: [], region: ['EMEA'] } }, approvalMode: 'per_account', leaderVersionId: null, userVersionId: null, policy: { approvalDays: 5, maxHoldDays: 60, maxHolds: 2, recontactDays: 90, headsupWaitDays: 5, linkDays: 45, alertHours: 48, sendHour: 9 },
    senderName: 'Mara', replyTo: 'mara@demo.invalid', gift: null, messages: [{ offsetDays: 0, subject: 'Hello', body: 'Hello {{first_name}}' }] };
  const made = await go({ method: 'POST', url: '/api/campaigns', payload: body, headers: { cookie: mara } });
  expect(made.statusCode).toBe(200);
  const id = made.json().id;
  const start = await go({ method: 'POST', url: `/api/campaigns/${id}/status`, payload: { status: 'active' }, headers: { cookie: mara } });
  expect(start.statusCode).toBe(400);
  expect((await all('select status from campaign where id=$1', [id]))[0].status).toBe('draft');
  expect((await go({ method: 'PUT', url: `/api/campaigns/${id}`, payload: { ...body, userVersionId: s.user }, headers: { cookie: mara } })).statusCode).toBe(200);
  expect((await go({ method: 'POST', url: `/api/campaigns/${id}/status`, payload: { status: 'active' }, headers: { cookie: mara } })).statusCode).toBe(200);
  const due = (await go({ url: `/api/campaigns/${id}/eligibility`, headers: { cookie: mara } })).json();
  expect(due.filter((d: any) => d.outcome === 'in').every((d: any) => d.approvalId && d.approval === 'awaiting')).toBe(true);
});
