import pg from 'pg';
import { readdirSync, readFileSync } from 'node:fs';
import { sha256 } from './crypto.ts';

const dir = new URL('../../db/migrations/', import.meta.url);

export async function migrate(ownerUrl: string, appUrl: string, ca?: string | null) {
  const c = new pg.Client({ connectionString: ownerUrl, ssl: ca ? { ca: readFileSync(ca, 'utf8') } : undefined });
  await c.connect();
  try {
    // One migration runs at a time, also when two containers start together.
    await c.query('select pg_advisory_lock(7214001)');
    await c.query('create table if not exists schema_migration (name text primary key, hash text not null, applied_at timestamptz not null default now())');
    const done = new Map((await c.query('select name, hash from schema_migration')).rows.map((r) => [r.name, r.hash]));
    const applied: string[] = [];
    for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      const sql = readFileSync(new URL(name, dir), 'utf8');
      if (done.has(name)) {
        if (done.get(name) !== sha256(sql)) throw new Error(`Migration ${name} changed after it was applied.`);
        continue;
      }
      await c.query('begin');
      try {
        await c.query(sql);
        await c.query('insert into schema_migration(name, hash) values ($1,$2)', [name, sha256(sql)]);
        await c.query('commit');
      } catch (e) { await c.query('rollback'); throw e; }
      applied.push(name);
    }
    const app = new URL(appUrl);
    const user = decodeURIComponent(app.username), password = decodeURIComponent(app.password);
    const exists = (await c.query('select 1 from pg_roles where rolname=$1', [user])).rowCount;
    await c.query(`${exists ? 'alter' : 'create'} role ${c.escapeIdentifier(user)} login noinherit password ${c.escapeLiteral(password)}`);
    await c.query(`grant cs_staff, cs_survey, cs_system to ${c.escapeIdentifier(user)} with inherit false, set true`);
    return applied;
  } finally { await c.end(); }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()!)) {
  const { config } = await import('./config.ts');
  if (!config.ownerDatabaseUrl) throw new Error('Set OWNER_DATABASE_URL.');
  const applied = await migrate(config.ownerDatabaseUrl, config.databaseUrl, config.databaseCa);
  console.log(applied.length ? `Applied ${applied.join(', ')}` : 'The database is up to date.');
  process.exit(0);
}
