import { resolveTxt, resolveCname } from 'node:dns/promises';
import { asSystem } from '../db.ts';
import { readSecret, setting } from '../settings.ts';
import { mailer } from '../providers/email.ts';
import { salesforceClient } from '../providers/salesforce.ts';
import { slackCheck, slackMessage, slackUserId } from '../providers/slack.ts';
import { reader } from '../providers/reader.ts';
import { config } from '../config.ts';
import { UserError } from '../engine/campaigns.ts';
import type { User } from './auth.ts';

const txt = async (name: string) => (await resolveTxt(name).catch(() => [])).map((x) => x.join(''));
export async function domainLines(domain: string, selectors: string[], look = txt) {
  const spf = (await look(domain)).filter((t) => /^v=spf1\b/i.test(t)), dmarc = (await look(`_dmarc.${domain}`)).filter((t) => /^v=DMARC1\b/i.test(t));
  const lines = [
    spf.length === 1 ? 'SPF: found.' : spf.length ? 'SPF: problem. The domain has more than one SPF record. Keep one.' : 'SPF: not found. Add an SPF record for your email provider.',
    dmarc.length ? `DMARC: found (${/p=(\w+)/i.exec(dmarc[0])?.[1] ?? 'no policy'}).` : 'DMARC: not found. Add a record at _dmarc.' + domain + '.',
  ];
  if (!selectors.length) lines.push('DKIM: enter the selectors from your email provider to check them.');
  for (const s of selectors) {
    const name = `${s}._domainkey.${domain}`;
    const ok = (await look(name)).some((t) => /p=[A-Za-z0-9+/]/.test(t)) || (look === txt && (await resolveCname(name).catch(() => [])).length > 0);
    lines.push(`DKIM ${s}: ${ok ? 'found.' : 'not found.'}`);
  }
  return lines;
}

/** One test for each connection. A test reads or sends one message to the administrator, and changes nothing else. */
export const CHECKS: Record<string, (u: User) => Promise<string[]>> = {
  async domain() {
    const s = await asSystem((tx) => setting(tx, 'email'));
    const domain = s.from.split('@')[1];
    if (!domain) throw new UserError('Enter the sender address first.');
    return domainLines(domain, s.dkimSelectors.split(/[\s,]+/).filter(Boolean));
  },
  async email(u) {
    const m = await mailer();
    if (m.name === 'capture') throw new UserError('No email provider is connected. Messages go to the test inbox.');
    const s = await asSystem((tx) => setting(tx, 'email'));
    await m.send({ sendId: null, to: u.email, fromName: 'Customer Surveys', from: s.from, subject: 'Test message from Customer Surveys', html: '<p>The email connection works.</p>', text: 'The email connection works.' });
    return [`Sent a test message to ${u.email}. Check that it arrived.`];
  },
  async salesforce() {
    const { client } = await salesforceClient();
    const n = await client.query('SELECT Id FROM Account LIMIT 5'), c = await client.query('SELECT Id FROM Contract LIMIT 5'), p = await client.query('SELECT Id FROM Contact LIMIT 5');
    return ['Signed in to Salesforce.', `Accounts: ${n.length ? 'readable' : 'none found'}.`, `Contracts: ${c.length ? 'readable' : 'none found'}.`, `Contacts: ${p.length ? 'readable' : 'none found'}.`];
  },
  async slack(u) {
    const t = await asSystem((tx) => readSecret(tx, 'slack_bot_token'));
    if (!t) throw new UserError('Enter the Slack bot token first.');
    const a = await slackCheck(t), id = await slackUserId(t, u.email);
    if (!id) return [`Connected to ${a.team}.`, `Slack has no person with the address ${u.email}.`];
    await slackMessage(t, id, { title: 'The Slack connection works.', url: config.publicUrl });
    return [`Connected to ${a.team}.`, 'Sent you a test message.'];
  },
  async claude() {
    const r = await asSystem((tx) => reader(tx));
    if (!r) throw new UserError('Turn Claude on and enter the key first.');
    const x = await r.read({ question: 'How is it going?', comment: 'Great, the third outage this week.', themes: ['Reliability', 'Support', 'Other'] });
    return [`${r.name} answered.`, `It read the sample as ${x.sentiment}, with the concern “${x.concern}”.`];
  },
  async gifts() {
    const s = await asSystem(async (tx) => ({ g: await setting(tx, 'gifts'), k: await readSecret(tx, 'tremendous_api_key') }));
    if (!s.k) throw new UserError('Enter the Tremendous key first.');
    const r = await fetch(`https://${s.g.sandbox ? 'testflight' : 'www'}.tremendous.com/api/v2/funding_sources`, { headers: { authorization: `Bearer ${s.k}` }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`Tremendous answered with ${r.status}.`);
    return [`Connected to Tremendous (${s.g.sandbox ? 'test mode, no real money' : 'real orders'}).`];
  },
  async oidc() {
    const s = await asSystem((tx) => setting(tx, 'oidc'));
    const { discovery } = await import('openid-client');
    const c = await discovery(new URL(s.issuer), s.clientId);
    return [`Found the sign-in service at ${c.serverMetadata().issuer}.`, `Register this return address there: ${config.publicUrl}/auth/callback`];
  },
};
