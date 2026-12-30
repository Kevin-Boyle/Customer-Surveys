import pg from 'pg';
import { readFileSync } from 'node:fs';
import { config } from './config.ts';

pg.types.setTypeParser(1082, (v) => v); // Keep a date as YYYY-MM-DD text.
pg.types.setTypeParser(20, (v) => Number(v));

const ssl = config.databaseCa ? { ca: readFileSync(config.databaseCa, 'utf8'), rejectUnauthorized: true } : undefined;
export const pool = new pg.Pool({ connectionString: config.databaseUrl, ssl, max: 10 });
pool.on('error', (e) => console.error(JSON.stringify({ level: 'error', msg: 'idle database connection failed', error: e.message })));

export type Tx = {
  rows<T = any>(sql: string, values?: unknown[]): Promise<T[]>;
  one<T = any>(sql: string, values?: unknown[]): Promise<T | undefined>;
  count(sql: string, values?: unknown[]): Promise<number>;
};
type Role = 'cs_staff' | 'cs_survey' | 'cs_system';

async function inRole<T>(role: Role, key: string | null, id: string | null, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  let broken: Error | undefined;
  try {
    await c.query('begin');
    await c.query(`set local role ${role}`);
    if (key) await c.query('select set_config($1, $2, true)', [key, id ?? '']);
    const tx: Tx = {
      rows: async (s, v) => (await c.query(s, v)).rows,
      one: async (s, v) => (await c.query(s, v)).rows[0],
      count: async (s, v) => (await c.query(s, v)).rowCount ?? 0,
    };
    const out = await fn(tx);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback').catch((r) => { broken = r; });
    throw e;
  } finally {
    c.release(broken);
  }
}
/** Work for a signed-in person. The database limits the rows to the accounts that person can see. */
export const asStaff = <T>(userId: string, fn: (tx: Tx) => Promise<T>) => inRole('cs_staff', 'app.user_id', userId, fn);
/** Work for a survey page. The database limits the rows to one invitation. */
export const asSurvey = <T>(invitationId: string | null, fn: (tx: Tx) => Promise<T>) => inRole('cs_survey', 'app.invitation_id', invitationId, fn);
/** Work with no person present: the worker, sign-in and provider callbacks. */
export const asSystem = <T>(fn: (tx: Tx) => Promise<T>) => inRole('cs_system', null, null, fn);
