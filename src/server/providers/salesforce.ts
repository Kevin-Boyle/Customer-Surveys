import { asSystem } from '../db.ts';
import { now } from '../clock.ts';
import { readSecret, setting, type Settings } from '../settings.ts';
import { SYSTEM } from '../history.ts';
import { applyBatch, readRole, type Batch } from '../engine/import.ts';

type Fetch = typeof fetch;
const FIELD = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)?$/;

/** Reads named objects and fields only. This client has no function that writes to Salesforce. */
export class Salesforce {
  token = ''; base: string; version: string; id: string; secret: string; fetch: Fetch;
  constructor(o: { instanceUrl: string; apiVersion: string; clientId: string; clientSecret: string; fetch?: Fetch }) {
    this.base = o.instanceUrl.replace(/\/$/, ''); this.version = o.apiVersion; this.id = o.clientId; this.secret = o.clientSecret; this.fetch = o.fetch ?? fetch;
    const u = new URL(this.base);
    if (u.protocol !== 'https:' && u.hostname !== 'localhost') throw new Error('The Salesforce address must start with https://');
    if (u.hostname !== 'localhost' && !/\.(salesforce|force)\.com$/.test(u.hostname)) throw new Error('This is not a Salesforce address.');
  }
  async signIn() {
    const r = await this.fetch(`${this.base}/services/oauth2/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.id, client_secret: this.secret }), signal: AbortSignal.timeout(20_000) });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error(`salesforce_sign_in_${j.error ?? r.status}`);
    this.token = j.access_token;
  }
  async query(soql: string): Promise<any[]> {
    const out: any[] = [];
    let url: string | null = `${this.base}/services/data/${this.version}/query?q=${encodeURIComponent(soql)}`;
    let retried = false;
    while (url) {
      if (!this.token) await this.signIn();
      const r: Response = await this.fetch(url, { headers: { authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(60_000) });
      if (r.status === 401 && !retried) { retried = true; this.token = ''; continue; }
      const j: any = await r.json().catch(() => null);
      if (!r.ok) throw new Error(`salesforce_${j?.[0]?.errorCode ?? r.status}`);
      out.push(...j.records);
      // The next page must come from the same server.
      url = j.done ? null : this.base + String(j.nextRecordsUrl).replace(/^https?:\/\/[^/]+/, '');
    }
    return out;
  }
}

const pick = (o: any, path: string) => (path ? path.split('.').reduce((x, k) => x?.[k], o) : null) ?? null;

export async function readSalesforce(sf: Salesforce, fields: Settings['salesforce']['fields']): Promise<Batch> {
  for (const [k, v] of Object.entries(fields)) if (v && !FIELD.test(v)) throw new Error(`The field name for ${k} is not valid.`);
  const list = (...x: string[]) => [...new Set(x.filter(Boolean))].join(', ');
  const problems: string[] = [];
  const accounts = await sf.query(`SELECT ${list('Id', 'Name', 'Owner.Email', fields.status, fields.product, fields.region, fields.timezone)} FROM Account WHERE IsDeleted = false`);
  // A renewed customer has several contracts. The first and the latest start dates both stay available to the rule.
  const contracts = await sf.query(`SELECT AccountId, StartDate, Status FROM Contract WHERE AccountId != null AND Status != 'Draft'`);
  const contacts = await sf.query(`SELECT ${list('Id', 'AccountId', 'Email', 'Name', 'Title', fields.contactRole, fields.contactOptOut)} FROM Contact WHERE AccountId != null AND Email != null AND IsDeleted = false`);
  const starts = new Map<string, string[]>();
  for (const c of contracts) if (c.StartDate) starts.set(c.AccountId, [...(starts.get(c.AccountId) ?? []), c.StartDate]);
  const names = new Map<string, string>();
  for (const a of accounts) {
    const key = String(a.Name).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (names.has(key)) problems.push(`Salesforce has two accounts named ${a.Name}. Both were read. Check for a duplicate.`);
    names.set(key, a.Id);
  }
  return {
    source: 'salesforce', problems,
    accounts: accounts.map((a) => {
      const s = (starts.get(a.Id) ?? []).sort();
      return { externalId: a.Id, name: a.Name, status: pick(a, fields.status), product: pick(a, fields.product), region: pick(a, fields.region), timezone: pick(a, fields.timezone), leadEmail: a.Owner?.Email?.toLowerCase() ?? null, dates: { first_contract_start: s[0] ?? null, latest_contract_start: s.at(-1) ?? null } };
    }),
    contacts: contacts.map((c) => ({ externalId: c.Id, accountExternalId: c.AccountId, email: String(c.Email).trim().toLowerCase(), name: c.Name, title: c.Title, role: readRole(pick(c, fields.contactRole)), optedOut: pick(c, fields.contactOptOut) === true, timezone: null })),
  };
}

export async function salesforceClient() {
  const s = await asSystem(async (tx) => ({ set: await setting(tx, 'salesforce'), id: await readSecret(tx, 'salesforce_client_id'), secret: await readSecret(tx, 'salesforce_client_secret') }));
  if (!s.id || !s.secret || !s.set.instanceUrl) throw new Error('salesforce_not_configured');
  return { client: new Salesforce({ instanceUrl: s.set.instanceUrl, apiVersion: s.set.apiVersion, clientId: s.id, clientSecret: s.secret }), settings: s.set };
}
export async function syncSalesforce() {
  try {
    const { client, settings } = await salesforceClient();
    const batch = await readSalesforce(client, settings.fields);
    if (!batch.accounts.length) throw new Error('salesforce_returned_no_accounts');
    return await applyBatch(batch, SYSTEM);
  } catch (e: any) {
    await asSystem((tx) => tx.rows(`insert into import_run(source,started_at,finished_at,ok,problems) values ('salesforce',$1,$1,false,$2)`, [now(), JSON.stringify([String(e.message)])]));
    throw e;
  }
}
