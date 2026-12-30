import { parse } from 'csv-parse/sync';
import type { Tx } from '../db.ts';
import { asSystem } from '../db.ts';
import { now } from '../clock.ts';
import { record, type Actor } from '../history.ts';
import { validZone } from '../../shared/dates.ts';
import { UserError } from './campaigns.ts';

export type AccountRecord = { externalId: string; name: string; status: string | null; product: string | null; region: string | null; timezone: string | null; leadEmail: string | null; dates: Record<string, string | null> };
export type ContactRecord = { externalId: string | null; accountExternalId: string; email: string; name: string | null; title: string | null; role: string | null; optedOut: boolean; timezone: string | null };
export type Batch = { source: 'file' | 'salesforce'; accounts: AccountRecord[]; contacts: ContactRecord[]; problems: string[] };

export const COLUMNS = ['account_id', 'account_name', 'status', 'product', 'region', 'timezone', 'lead_email', 'first_contract_start', 'latest_contract_start', 'contact_name', 'contact_email', 'contact_title', 'contact_role', 'contact_opted_out', 'contact_timezone'];
export const EMAIL = /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+\.[^\s@<>(),;:"\\[\]]+$/;
const blank = (s: unknown) => (typeof s === 'string' && s.trim() ? s.trim() : null);

/** Finds the leader or user mark in source text. Returns null when the text is not clear. */
export function readRole(raw: string | null): 'leader' | 'user' | 'neither' | null {
  const r = raw?.trim().toLowerCase();
  if (!r) return null;
  if (['leader', 'executive', 'sponsor', 'decision maker', 'executive sponsor', 'economic buyer'].includes(r)) return 'leader';
  if (['user', 'admin', 'administrator', 'end user', 'champion', 'power user'].includes(r)) return 'user';
  return r === 'neither' ? 'neither' : null;
}

export function readFile(csv: string): Batch {
  if (csv.length > 20_000_000) throw new UserError('The file is larger than 20 MB.');
  let rows: Record<string, string>[];
  try { rows = parse(csv, { columns: (h: string[]) => h.map((x) => x.trim().toLowerCase().replace(/\s+/g, '_')), skip_empty_lines: true, trim: true, bom: true, relax_column_count: true }) as any; }
  catch (e: any) { throw new UserError(`The file is not a readable CSV file. ${e.message}`); }
  const lacks = ['account_id', 'account_name'].filter((c) => !rows.length || !(c in rows[0]));
  if (lacks.length) throw new UserError(`The file has no column named ${lacks.join(' or ')}.`);
  const problems: string[] = [];
  const accounts = new Map<string, AccountRecord>(), contacts: ContactRecord[] = [], seen = new Set<string>();
  rows.forEach((r, i) => {
    const line = i + 2, id = blank(r.account_id);
    if (!id) { problems.push(`Line ${line}: no account_id. The line was left out.`); return; }
    const next: AccountRecord = {
      externalId: id, name: blank(r.account_name) ?? id, status: blank(r.status), product: blank(r.product), region: blank(r.region), timezone: blank(r.timezone), leadEmail: blank(r.lead_email)?.toLowerCase() ?? null,
      dates: { first_contract_start: blank(r.first_contract_start), latest_contract_start: blank(r.latest_contract_start) },
    };
    const had = accounts.get(id);
    if (!had) accounts.set(id, next);
    else {
      // Later lines can fill gaps. A line that disagrees is reported, and the first value stays.
      for (const k of ['status', 'product', 'region', 'timezone', 'leadEmail'] as const) {
        if (had[k] === null) had[k] = next[k]; else if (next[k] !== null && next[k] !== had[k]) problems.push(`Line ${line}: ${k} for ${had.name} is “${next[k]}”, but an earlier line has “${had[k]}”. The earlier value was kept.`);
      }
      for (const k of Object.keys(next.dates)) {
        if (had.dates[k] === null) had.dates[k] = next.dates[k]; else if (next.dates[k] !== null && next.dates[k] !== had.dates[k]) problems.push(`Line ${line}: ${k} for ${had.name} is “${next.dates[k]}”, but an earlier line has “${had.dates[k]}”. The earlier value was kept.`);
      }
    }
    if (next.timezone && !validZone(next.timezone)) problems.push(`Line ${line}: the time zone “${next.timezone}” is not known. The company time zone will be used.`);
    const email = blank(r.contact_email)?.toLowerCase();
    if (!email) { if (blank(r.contact_name)) problems.push(`Line ${line}: ${r.contact_name} has no email address and was left out.`); return; }
    if (!EMAIL.test(email)) { problems.push(`Line ${line}: “${email}” is not an email address and was left out.`); return; }
    if (seen.has(id + '|' + email)) { problems.push(`Line ${line}: ${email} appears more than once for ${next.name}. One copy was kept.`); return; }
    seen.add(id + '|' + email);
    const role = readRole(r.contact_role);
    if (blank(r.contact_role) && !role) problems.push(`Line ${line}: the role “${r.contact_role}” is not leader, user or neither. The account lead will choose.`);
    contacts.push({ externalId: null, accountExternalId: id, email, name: blank(r.contact_name), title: blank(r.contact_title), role, optedOut: /^(1|true|yes|y)$/i.test(r.contact_opted_out ?? ''), timezone: blank(r.contact_timezone) });
  });
  return { source: 'file', accounts: [...accounts.values()], contacts, problems };
}

export async function applyBatch(b: Batch, actor: Actor) {
  return asSystem((tx) => applyIn(tx, b, actor));
}
async function applyIn(tx: Tx, b: Batch, actor: Actor) {
  await tx.rows('select pg_advisory_xact_lock(7214002)');
  const run = (await tx.one('insert into import_run(source,started_at) values ($1,$2) returning id', [b.source, now()]))!;
  const problems = [...b.problems];
  const leads = new Map((await tx.rows('select id, email from app_user where active')).map((u) => [u.email.toLowerCase(), u.id]));
  const ids = new Map<string, string>();
  const unknownLeads = new Set<string>();
  for (const a of b.accounts) {
    const lead = a.leadEmail ? (leads.get(a.leadEmail.toLowerCase()) ?? null) : null;
    if (a.leadEmail && !lead) unknownLeads.add(a.leadEmail);
    const row = (await tx.one(`insert into account(external_id,name,lead_id,status,product,region,timezone,dates,source,source_read_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      on conflict (external_id) do update set name=excluded.name, lead_id=excluded.lead_id, status=excluded.status, product=excluded.product, region=excluded.region, timezone=excluded.timezone,
      dates=excluded.dates, source=excluded.source, source_read_at=excluded.source_read_at, removed_at=null returning id`,
      [a.externalId, a.name, lead, a.status, a.product, a.region, a.timezone, JSON.stringify(a.dates), b.source, now()]))!;
    ids.set(a.externalId, row.id);
    await tx.rows('insert into account_policy(account_id) values ($1) on conflict do nothing', [row.id]);
  }
  for (const l of unknownLeads) problems.push(`No active staff member has the address ${l}. Their accounts have no lead.`);
  let people = 0;
  for (const c of b.contacts) {
    const account = ids.get(c.accountExternalId);
    if (!account) continue;
    // A person who asked for deletion stays out, also when the source still has them.
    const { addressHash } = await import('../crypto.ts');
    if (await tx.one('select 1 from opt_out where email_hash=$1 and email is null', [addressHash(c.email)])) continue;
    const p = (await tx.one(`insert into person(external_id,email,name,title,timezone,source_opted_out) values ($1,$2,$3,$4,$5,$6) on conflict (email) do update set
      external_id=coalesce(excluded.external_id,person.external_id), name=coalesce(excluded.name,person.name), title=coalesce(excluded.title,person.title), timezone=coalesce(excluded.timezone,person.timezone),
      source_opted_out=excluded.source_opted_out returning id`, [c.externalId, c.email, c.name, c.title, c.timezone, c.optedOut]))!;
    // A mark that a lead made stays. The source fills the mark only when no lead chose one.
    await tx.rows(`insert into account_person(account_id,person_id,role,mark_source) values ($1,$2,$3,case when $3::text is null then null else 'source' end) on conflict (account_id,person_id) do update set
      role=case when account_person.mark_source='lead' then account_person.role else coalesce(excluded.role,account_person.role) end,
      mark_source=case when account_person.mark_source='lead' then 'lead' else coalesce(excluded.mark_source,account_person.mark_source) end`, [account, p.id, c.role]);
    people++;
  }
  if (b.source === 'salesforce') {
    // The Salesforce read is complete, so a record that is absent was deleted or moved there.
    await tx.rows(`update account set removed_at=$2 where source='salesforce' and removed_at is null and not (external_id = any($1))`, [[...ids.keys()], now()]);
    const pairs = b.contacts.filter((c) => ids.has(c.accountExternalId)).map((c) => ids.get(c.accountExternalId) + '|' + c.email);
    await tx.rows(`delete from account_person ap using person p, account a where p.id=ap.person_id and a.id=ap.account_id and a.source='salesforce' and p.external_id is not null
      and not (ap.account_id::text||'|'||lower(p.email::text) = any($1))`, [pairs]);
  }
  const counts = { accounts: ids.size, contacts: people };
  await tx.rows('update import_run set finished_at=$2, ok=true, counts=$3, problems=$4 where id=$1', [run.id, now(), JSON.stringify(counts), JSON.stringify(problems.slice(0, 500))]);
  await record(tx, actor, 'import.finished', run.id, counts);
  return { ...counts, problems };
}
