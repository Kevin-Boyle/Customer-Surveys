import './setup.ts';
import { beforeAll, describe, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { asSystem } from '../src/server/db.ts';
import { seed } from '../src/server/demo/seed.ts';
import { moveClock } from '../src/server/clock.ts';
import { tick } from '../src/server/engine/worker.ts';
import { saveSecret, saveSetting } from '../src/server/settings.ts';
import * as C from '../src/server/engine/campaigns.ts';
import { answerSome } from '../src/server/demo/play.ts';

let app: FastifyInstance, s: Awaited<ReturnType<typeof seed>>, U: Record<string, string>;
const all = (sql: string, v?: unknown[]) => asSystem((tx) => tx.rows(sql, v));
const H = { 'x-customer-surveys': '1' };
let caller = 1;
/** Each call comes from a new address, so the request limits do not change other tests. */
const go = (o: any) => app.inject({ remoteAddress: `10.0.${caller >> 8}.${caller++ & 255}`, ...o, headers: { ...H, ...o.headers } });
const signIn = async (who: string) => { const r = await go({ method: 'POST', url: '/api/auth/demo', payload: { id: U[who] } }); return String(r.headers['set-cookie']).split(';')[0]; };
beforeAll(async () => {
  const { buildApp } = await import('../src/server/http/app.ts');
  app = await buildApp();
  const d = new Date(); d.setUTCHours(15, 0, 0, 0); while (d.getUTCDay() !== 3 || +d < Date.now()) d.setUTCDate(d.getUTCDate() + 1);
  await moveClock(+d - Date.now());
  s = await seed({ active: true }); U = Object.fromEntries(Object.entries(s.users).map(([k, v]) => [k.split('@')[0], v])); await tick();
  for (const e of (await all(`select e.id, a.lead_id from enrollment e join account a on a.id=e.account_id order by e.id limit 20`))) {
    for (const p of await all('select person_id from enrollment_person where enrollment_id=$1 and audience is null', [e.id])) await C.markPerson(e.lead_id, e.id, p.person_id, 'user');
    await C.decide(e.lead_id, e.id, { choice: 'approve', coverageNote: 'Test' }); await C.markHeadsup(e.lead_id, e.id, 'email');
  }
  for (let k = 0; k < 2; k++) { await moveClock(864e5); await tick(); }
});

describe('mail scanners', () => {
  test('a scanner that opens every link in every email changes nothing', async () => {
    const mails = await all('select html, body from captured_mail');
    const links = [...new Set(mails.flatMap((m) => [...(m.html + ' ' + m.body).matchAll(/https?:\/\/localhost:8080(\/[^\s"'<>]*)/g)].map((x) => x[1])))];
    expect(links.filter((l) => l.startsWith('/s/')).length).toBeGreaterThan(40);
    expect(links.filter((l) => l.startsWith('/u/')).length).toBeGreaterThan(40);
    expect(links.filter((l) => l.startsWith('/approvals/')).length).toBeGreaterThan(20);
    const tables = ['enrollment', 'enrollment_person', 'approval_decision', 'response', 'answer', 'opt_out', 'send', 'reward', 'quote_permission', 'alert', 'job', 'history'];
    const existing = (await all(`select tablename from pg_tables where schemaname='public'`)).map((x) => x.tablename);
    const look = async () => JSON.stringify([await Promise.all(tables.filter((t) => existing.includes(t)).map((t) => all(`select * from ${t} order by 1,2`))), await all(`select id, status, stop_reason, opened_at from invitation order by id`).catch(() => all('select id, status, stop_reason from invitation order by id'))]);
    const before = await look();
    for (const l of links) {
      for (const method of ['HEAD', 'GET']) expect((await go({ method, url: l, headers: { 'x-customer-surveys': '' } })).statusCode).toBeLessThan(500);
      // Some scanners run the page script too. These are the calls that the page makes before a click.
      if (l.startsWith('/s/')) { const t = l.slice(3).split('?')[0]; expect((await go({ url: `/api/survey/${t}` })).statusCode).toBe(200); expect((await go({ method: 'POST', url: `/api/survey/${t}/viewed` })).statusCode).toBe(200); }
      if (l.startsWith('/u/')) expect((await go({ url: `/api/unsubscribe/${l.slice(3).split('?')[0]}` })).statusCode).toBe(200);
    }
    expect(await look()).toBe(before);
  });
  test('the first survey response holds no personal data', async () => {
    const m = (await all(`select html, recipient from captured_mail where send_id is not null limit 1`))[0];
    const t = /\/s\/([\w-]+)/.exec(m.html)![1], r = await go({ url: `/api/survey/${t}` });
    expect(r.body).not.toContain(m.recipient); expect(r.headers['referrer-policy']).toBe('no-referrer'); expect(r.headers['cache-control']).toBe('no-store');
  });
  test('one-click opt-out from a mail program stops the messages', async () => {
    const m = (await all(`select headers, recipient from captured_mail where send_id is not null order by created_at limit 1`))[0];
    const url = new URL(/<([^>]+)>/.exec(m.headers['List-Unsubscribe'])![1]).pathname;
    const r = await go({ method: 'POST', url, headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-customer-surveys': '' }, payload: 'List-Unsubscribe=One-Click' });
    expect(r.statusCode).toBe(200);
    expect(await all('select source from opt_out where email=$1', [m.recipient])).toEqual([{ source: 'mail_program' }]);
  });
});

describe('access', () => {
  test('every staff route needs a sign-in', async () => {
    const routes = ['/api/me', '/api/home', '/api/campaigns', '/api/accounts', '/api/alerts', '/api/quotes', '/api/gifts', '/api/history', '/api/settings', '/api/staff', '/api/outbox', '/api/opt-outs', '/api/health/detail', `/api/campaigns/${s.campaign}/report`, `/api/campaigns/${s.campaign}/report.csv`];
    for (const url of routes) expect([url, (await go({ url })).statusCode]).toEqual([url, 401]);
  });
  test('an account lead cannot reach the work of an administrator or another lead', async () => {
    const cookie = await signIn('teo');
    for (const [method, url, payload] of [['GET', '/api/settings'], ['GET', '/api/staff'], ['GET', '/api/outbox'], ['GET', '/api/history'], ['PUT', '/api/settings/company', { testMode: false }], ['POST', '/api/import', { csv: 'x', apply: true }], ['POST', `/api/campaigns/${s.campaign}/status`, { status: 'closed' }], ['POST', '/api/demo/clock', { days: 1 }]] as any) {
      const code = (await go({ method, url, payload, headers: { cookie } })).statusCode; expect([url, code === 403 || code === 404]).toEqual([url, true]);
    }
    const other = (await all('select id from account where lead_id<>$1 limit 1', [U.teo]))[0];
    expect((await go({ url: `/api/accounts/${other.id}`, headers: { cookie } })).statusCode).toBe(404);
    const list = (await go({ url: '/api/accounts', headers: { cookie } })).json().accounts;
    expect(new Set(list.map((a: any) => a.lead))).toEqual(new Set(['Teo Brandt']));
    const report = (await go({ url: `/api/campaigns/${s.campaign}/report.csv`, headers: { cookie } })).body;
    expect(report).not.toContain('Noor Castellanos');
  });
  test('a request from another site is refused', async () => {
    const cookie = await signIn('mara');
    expect((await go({ method: 'POST', url: `/api/campaigns/${s.campaign}/status`, payload: { status: 'paused' }, headers: { cookie, 'x-customer-surveys': '' } })).statusCode).toBe(403);
    expect(String((await go({ method: 'POST', url: '/api/auth/demo', payload: { id: U.mara } })).headers['set-cookie'])).toMatch(/HttpOnly.*SameSite=Lax/i);
  });
  test('secrets go in and never come out', async () => {
    const cookie = await signIn('robin'), value = 'xoxb-very-secret-value';
    await go({ method: 'PUT', url: '/api/secrets/slack_bot_token', payload: { value }, headers: { cookie } });
    await asSystem((tx) => saveSecret(tx, 'slack_bot_token', value));
    const r = await go({ url: '/api/settings', headers: { cookie } });
    expect(r.statusCode).toBe(200); expect(r.body).not.toContain('very-secret');
    expect(JSON.stringify(await all('select * from secret'))).not.toContain('very-secret');
  });
  test('wrong links and guesses give the same plain answer, and guessing is limited', async () => {
    const codes = [];
    for (let i = 0; i < 130; i++) codes.push((await app.inject({ url: `/api/survey/guess${i}`, remoteAddress: '192.0.2.9' })).statusCode);
    expect(codes[0]).toBe(404); expect(codes.at(-1)).toBe(429);
  });
  test('the log never holds a survey link', async () => {
    const m = (await all(`select html from captured_mail where send_id is not null order by created_at desc limit 1`))[0], t = /\/s\/([\w-]+)/.exec(m.html)![1];
    const lines: string[] = [], old = console.log; console.log = (x: any) => { lines.push(String(x)); };
    await go({ method: 'POST', url: `/api/survey/${t}/viewed` }); await new Promise((r) => setTimeout(r, 20)); console.log = old;
    expect(lines.join()).toContain('/api/survey/:token/viewed'); expect(lines.join()).not.toContain(t);
  });
});

test('the demo cannot send real email, even with a provider in the settings', async () => {
  const net = await import('node:net'); let calls = 0;
  const server = net.createServer((c) => { calls++; c.destroy(); }).listen(0); await new Promise((r) => server.once('listening', r));
  await asSystem((tx) => saveSetting(tx, 'email', { provider: 'smtp', smtpHost: 'localhost', smtpPort: (server.address() as any).port, from: 'a@b.example' }));
  await asSystem((tx) => saveSetting(tx, 'company', { testMode: false }));
  const before = (await all('select count(*) as n from captured_mail'))[0].n;
  for (let k = 0; k < 7; k++) { await moveClock(864e5); await tick(); }
  expect((await all('select count(*) as n from captured_mail'))[0].n).toBeGreaterThan(before);
  expect(calls).toBe(0); server.close();
});

test('every staff page of data loads after replies arrive', async () => {
  await answerSome(0.8); await tick();
  const cookie = await signIn('mara');
  for (const url of ['/api/home', '/api/alerts', '/api/quotes', '/api/gifts', '/api/history', '/api/outbox', `/api/campaigns/${s.campaign}/sends`, `/api/campaigns/${s.campaign}/approvals`, `/api/campaigns/${s.campaign}/eligibility`, `/api/campaigns/${s.campaign}/report`]) expect([url, (await go({ url, headers: { cookie } })).statusCode]).toEqual([url, 200]);
});
