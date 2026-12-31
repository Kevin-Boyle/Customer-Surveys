import pg from 'pg';
import { randomBytes } from 'node:crypto';

/** Makes an empty database for one test file. */
const base = process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:5433/postgres';
const name = 'cs_test_' + randomBytes(5).toString('hex');


const url = (user: string, pass: string) => { const u = new URL(base); u.username = user; u.password = pass; u.pathname = '/' + name; return u.toString(); };

const admin = new pg.Client({ connectionString: base });
await admin.connect();
await admin.query('select pg_advisory_lock(99)');
if (!(await admin.query(`select 1 from pg_roles where rolname='cs_test_owner'`)).rowCount) await admin.query(`create role cs_test_owner login createrole password 'owner'`);
for (const r of ['cs_staff', 'cs_survey', 'cs_system']) {
  if (!(await admin.query('select 1 from pg_roles where rolname=$1', [r])).rowCount) await admin.query(`create role ${r} nologin`);
  await admin.query(`grant ${r} to cs_test_owner with admin option`);
}
await admin.query(`create database ${name} owner cs_test_owner`);
process.env.OWNER_DATABASE_URL = url('cs_test_owner', 'owner');
process.env.DATABASE_URL = url('cs_test_app', 'app');
const { migrate } = await import('../src/server/migrate.ts');
if (!(await admin.query(`select 1 from pg_roles where rolname='cs_test_app'`)).rowCount) await admin.query(`create role cs_test_app login password 'app'`);
await admin.query('grant cs_test_app to cs_test_owner with admin option');
await migrate(process.env.OWNER_DATABASE_URL, process.env.DATABASE_URL);
await admin.query('select pg_advisory_unlock(99)');

const { afterAll } = await import('vitest');
afterAll(async () => {
  await (await import('../src/server/db.ts')).pool.end();
  await admin.query(`drop database ${name} with (force)`);
  await admin.end();
});
export const owner = async () => { const c = new pg.Client({ connectionString: process.env.OWNER_DATABASE_URL }); await c.connect(); return c; };
