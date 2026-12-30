import './setup.ts';
import { expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import pg from 'pg';
import { asSystem } from '../src/server/db.ts';
import { seed } from '../src/server/demo/seed.ts';
import { tick } from '../src/server/engine/worker.ts';
import * as C from '../src/server/engine/campaigns.ts';
import { moveClock } from '../src/server/clock.ts';

test('a backup restores into an empty database, and nothing that may have left goes out again', async () => {
  await seed({ active: true }); await tick();
  const all = (q: string) => asSystem((tx) => tx.rows(q));
  for (const e of await all('select e.id, a.lead_id from enrollment e join account a on a.id=e.account_id order by e.id limit 8')) {
    for (const p of await all(`select person_id from enrollment_person where enrollment_id='${e.id}' and audience is null`)) await C.markPerson(e.lead_id, e.id, p.person_id, 'user');
    await C.decide(e.lead_id, e.id, { choice: 'approve', coverageNote: 'Test' }); await C.markHeadsup(e.lead_id, e.id, 'email');
  }
  for (let i = 0; i < 4; i++) { await moveClock(864e5); await tick(); }
  // These messages were due when the backup was made, so they may have left since then.
  await all(`update send set due_at=now() - interval '1 minute' where status='scheduled' and step=2`);
  const waiting = (await all(`select count(*) as n from send where status='scheduled' and due_at <= now()`))[0].n; expect(waiting).toBeGreaterThan(5);
  const count = async (q: (s: string) => Promise<any[]>) => (await q(`select (select count(*) from account) a, (select count(*) from person) p, (select count(*) from send) s, (select count(*) from history) h`))[0];
  const before = await count(all), file = mkdtempSync(tmpdir() + '/cs-') + '/backup.dump', from = process.env.OWNER_DATABASE_URL!, u = new URL(from), name = u.pathname.slice(1) + '_restored';
  const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:5433/postgres' }); await admin.connect();
  await admin.query(`create database ${name} owner cs_test_owner`); u.pathname = '/' + name;
  const appUrl = new URL(process.env.DATABASE_URL!); appUrl.pathname = '/' + name;
  try {
    const t = Date.now(), run = (f: string, a: string[]) => execFileSync(f, a, { env: { ...process.env, DATABASE_URL: appUrl.toString() }, encoding: 'utf8' });
    run('scripts/backup.sh', [from, file]); const out = run('scripts/restore.sh', [u.toString(), file]);
    console.log(`Backup and restore took ${Date.now() - t} ms`);
    expect(out).toMatch(/Paused 1 campaigns and marked \d+ messages/);
    expect(() => run('scripts/restore.sh', [u.toString(), file])).toThrow();
    const c = new pg.Client({ connectionString: u.toString() }); await c.connect();
    const q = async (s: string) => (await c.query(s)).rows, n = await count(q);
    expect({ ...n, h: n.h - 1 }).toEqual(before);
    expect((await q(`select status from campaign`))[0].status).toBe('paused');
    expect(Number((await q(`select count(*) as n from send where status='scheduled' and due_at <= now()`))[0].n)).toBe(0);
    await c.end();
  } finally { await admin.query(`drop database ${name} with (force)`); await admin.end(); }
});
