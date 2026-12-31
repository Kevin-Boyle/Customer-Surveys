import type { Tx } from '../db.ts';
import { asStaff, asSystem } from '../db.ts';
import { config, isDemo } from '../config.ts';
import { now } from '../clock.ts';
import { record, SYSTEM } from '../history.ts';
import { setting } from '../settings.ts';
import { addressHash, surveyToken, unsubscribeToken } from '../crypto.ts';
import { addDays, dayIn, instantAt, skipWeekend } from '../../shared/dates.ts';
import { filterMiss } from './eligibility.ts';
import { isOptedOut, POLICY, stopInvitation, UserError, zoneFor, type Policy } from './campaigns.ts';
import { escapeHtml, fill, layout } from './mail.ts';
import { notify } from './notify.ts';
import { MailError, mailer, type Mail, type Mailer } from '../providers/email.ts';

/** Points in a send where the crash test stops the process. */
export type CrashPoint = 'before_claim' | 'claimed_not_saved' | 'claimed' | 'accepted' | 'result_not_saved' | 'recorded';
export type Hooks = { at?: (p: CrashPoint) => void | Promise<void> };

/** A send that stays in "sending" for longer than this has an unknown result. */
const LEASE_SECONDS = 120;

async function blockFor(tx: Tx, s: any): Promise<{ stop?: string; wait?: string } | null> {
  if (s.enrollment_status !== 'launched') return { stop: 'account_closed' };
  if (s.invitation_status !== 'active') return { stop: s.stop_reason ?? 'stopped' };
  if (s.response_status === 'submitted') return { stop: 'finished' };
  if (new Date(s.expires_at) <= now()) return { stop: 'link_expired' };
  if (!s.email || s.deleted_at) return { stop: 'no_address' };
  if (s.departed || !s.still_linked) return { stop: 'left_company' };
  if (s.bounced_at) return { stop: 'address_bounced' };
  if (s.source_opted_out || (await isOptedOut(tx, s.email, s.campaign_id))) return { stop: 'opted_out' };
  if (filterMiss(s.rule.filters, s.account)) return { stop: 'customer_left' };
  const policy: Policy = { ...POLICY, ...s.policy };
  if (s.step === 1 && (await tx.one(`select 1 from send x join invitation i on i.id=x.invitation_id where i.person_id=$1 and i.campaign_id<>$2 and x.status in ('sent','delivered','unknown','sending')
    and coalesce(x.sent_at, x.claimed_at) > $3::timestamptz - make_interval(days => $4)`, [s.person_id, s.campaign_id, now(), policy.recontactDays]))) return { stop: 'surveyed_recently' };
  if (!isDemo) {
    const company = await setting(tx, 'company');
    if (company.testMode && !addressAllowed(s.email, company.allowedAddresses)) return { stop: 'test_mode' };
    if (s.account.source === 'salesforce') {
      const sf = await setting(tx, 'salesforce');
      if (+now() - +new Date(s.account.source_read_at) > sf.maxAgeHours * 36e5) return { wait: 'old_account_data' };
    }
  }
  return null;
}
/** An entry is a full address or a domain that starts with @. */
export function addressAllowed(email: string, allowed: string[]) {
  const e = email.toLowerCase();
  return allowed.some((a) => { const x = a.trim().toLowerCase(); return x.startsWith('@') ? x.length > 1 && e.endsWith(x) : e === x; });
}

export function composeInvitation(s: { step: { subject: string; body: string }; person: { name: string | null; email: string }; accountName: string; senderName: string; replyTo: string; from: string; brand: any; company: any; invitationId: string; sendId: string | null }): Mail {
  const values = { first_name: s.person.name?.trim().split(/\s+/)[0] || 'there', company: s.accountName, sender: s.senderName };
  const link = `${config.publicUrl}/s/${surveyToken(s.invitationId)}`;
  const stop = `${config.publicUrl}/u/${unsubscribeToken(s.invitationId)}`;
  const { html, text } = layout({
    brand: s.brand, body: fill(s.step.body, values), button: { label: 'Open the survey', url: link },
    footer: [
      `${escapeHtml(s.brand.companyName)} sent this survey to ${escapeHtml(s.person.email)}. The account team will see your name and your answers.`,
      `<a href="${stop}">Stop survey emails</a>`,
      ...(s.company.privacyUrl ? [`<a href="${escapeHtml(s.company.privacyUrl)}">Privacy notice</a>`] : []),
      ...(s.company.postalAddress ? [escapeHtml(s.company.postalAddress)] : []),
    ],
  });
  return {
    sendId: s.sendId, to: s.person.email, fromName: s.senderName, from: s.from, replyTo: s.replyTo,
    subject: fill(s.step.subject, values).replace(/[\r\n]+/g, ' '), html, text,
    headers: { 'List-Unsubscribe': `<${stop}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  };
}

/** Takes one due send. It checks every rule again, then saves the claim before the message leaves. */
async function claim(hooks: Hooks): Promise<{ mail: Mail; id: string } | 'skipped' | null> {
  return asSystem(async (tx) => {
    const s = await tx.one(`select s.id, s.step, s.invitation_id, i.campaign_id, i.person_id, i.status as invitation_status, i.stop_reason, i.expires_at, i.account_id,
        e.status as enrollment_status, c.policy, c.rule, c.sender_name, c.reply_to, c.owner_id, r.status as response_status,
        p.name as person_name, p.email, p.departed, p.bounced_at, p.deleted_at, p.source_opted_out, to_jsonb(a) as account,
        exists (select 1 from account_person ap where ap.account_id=i.account_id and ap.person_id=i.person_id) as still_linked
      from send s join invitation i on i.id=s.invitation_id join enrollment e on e.id=i.enrollment_id join campaign c on c.id=i.campaign_id
      join person p on p.id=i.person_id join account a on a.id=i.account_id left join response r on r.invitation_id=i.id
      where s.status='scheduled' and s.due_at <= $1 and c.status='active' order by s.due_at, s.id limit 1 for update of s, p skip locked`, [now()]);
    if (!s) return null;
    const block = await blockFor(tx, s);
    if (block?.wait) {
      await tx.rows(`update send set due_at=$2, detail=$3 where id=$1`, [s.id, new Date(+now() + 36e5), block.wait]);
      await notify(tx, { user: s.owner_id, kind: 'problem', path: '/connections', title: 'Survey emails are waiting because the Salesforce data is old', key: `stale:${s.campaign_id}:${now().toISOString().slice(0, 10)}` });
      return 'skipped';
    }
    if (block?.stop) {
      await stopInvitation(tx, s.invitation_id, block.stop);
      await tx.rows(`update send set status='cancelled', detail=$2 where id=$1`, [s.id, block.stop]);
      return 'skipped';
    }
    const step = await tx.one('select subject, body from message_step where campaign_id=$1 and position=$2', [s.campaign_id, s.step]);
    if (!step) { await tx.rows(`update send set status='cancelled', detail='no_message' where id=$1`, [s.id]); return 'skipped'; }
    await tx.rows(`update send set status='sending', claimed_at=clock_timestamp(), detail=null where id=$1`, [s.id]);
    await record(tx, SYSTEM, 'send.claimed', s.id, { invitation: s.invitation_id, step: s.step });
    const [brand, company, email] = [await setting(tx, 'brand'), await setting(tx, 'company'), await setting(tx, 'email')];
    const mail = composeInvitation({ step, person: { name: s.person_name, email: s.email }, accountName: s.account.name, senderName: s.sender_name, replyTo: s.reply_to, from: email.from || 'surveys@demo.invalid', brand, company, invitationId: s.invitation_id, sendId: s.id });
    await hooks.at?.('claimed_not_saved');
    return { mail, id: s.id };
  });
}

async function scheduleNext(tx: Tx, sendId: string) {
  const s = await tx.one(`select s.*, i.campaign_id, i.status as invitation_status, p.timezone as person_zone, a.timezone as account_zone, c.policy from send s join invitation i on i.id=s.invitation_id
    join person p on p.id=i.person_id join account a on a.id=i.account_id join campaign c on c.id=i.campaign_id where s.id=$1`, [sendId]);
  if (!s || s.invitation_status !== 'active') return;
  const next = await tx.one('select position, offset_days from message_step where campaign_id=$1 and position > $2 order by position limit 1', [s.campaign_id, s.step]);
  if (!next) return;
  const first = (await tx.one('select coalesce(sent_at, claimed_at) as at from send where invitation_id=$1 and step=1', [s.invitation_id]))!;
  const zone = zoneFor({ timezone: s.person_zone }, { timezone: s.account_zone }, (await setting(tx, 'company')).timezone);
  const planned = addDays(dayIn(new Date(first.at), zone), next.offset_days);
  // A late message must not make two messages arrive on the same day.
  const earliest = addDays(dayIn(now(), zone), 2);
  const day = skipWeekend(planned > earliest ? planned : earliest);
  await tx.rows('insert into send(invitation_id,account_id,step,due_at) values ($1,$2,$3,$4) on conflict do nothing',
    [s.invitation_id, s.account_id, next.position, instantAt(day, ({ ...POLICY, ...s.policy } as Policy).sendHour, zone)]);
}

async function markUnknown(tx: Tx, sendId: string, detail: string) {
  const s = await tx.one(`update send set status='unknown', detail=$2 where id=$1 and status='sending' returning id, invitation_id`, [sendId, detail]);
  if (!s) return;
  await record(tx, SYSTEM, 'send.unknown', sendId, { code: detail });
  const c = await tx.one('select c.id, c.owner_id, c.name from invitation i join campaign c on c.id=i.campaign_id where i.id=$1', [s.invitation_id]);
  await notify(tx, { user: c!.owner_id, kind: 'problem', path: `/campaigns/${c!.id}?tab=sends`, title: `Check a message with an unknown result in ${c!.name}`, key: `unknown:${sendId}` });
}

export async function sendDue(opts: { mailer?: Mailer; hooks?: Hooks; limit?: number } = {}) {
  const hooks = opts.hooks ?? {};
  const via = opts.mailer ?? (await mailer());
  let sent = 0;
  for (let i = 0; i < (opts.limit ?? 200); i++) {
    await hooks.at?.('before_claim');
    const c = await claim(hooks);
    if (!c) break;
    if (c === 'skipped') continue;
    await hooks.at?.('claimed');
    try {
      const { providerId } = await via.send(c.mail);
      await hooks.at?.('accepted');
      await asSystem(async (tx) => {
        // A delivery report can arrive before this update. Do not replace it.
        await tx.rows(`update send set status=case when status in ('sending','unknown') then 'sent' else status end, sent_at=coalesce(sent_at,$2), provider_id=$3 where id=$1`, [c.id, now(), providerId]);
        await record(tx, SYSTEM, 'send.sent', c.id);
        await scheduleNext(tx, c.id);
        await hooks.at?.('result_not_saved');
      });
      sent++;
      await hooks.at?.('recorded');
    } catch (e) {
      if (!(e instanceof MailError)) throw e;
      const code = e.message.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 60);
      await asSystem(async (tx) => {
        if (e.outcome === 'unclear') return markUnknown(tx, c.id, code);
        if (e.outcome === 'retry') await tx.rows(`update send set status='scheduled', due_at=$2, detail=$3 where id=$1`, [c.id, new Date(+now() + 5 * 60e3), code]);
        else {
          await tx.rows(`update send set status='failed', detail=$2 where id=$1`, [c.id, code]);
          const o = await tx.one('select c.id, c.owner_id, c.name from send s join invitation i on i.id=s.invitation_id join campaign c on c.id=i.campaign_id where s.id=$1', [c.id]);
          await notify(tx, { user: o!.owner_id, kind: 'problem', path: `/campaigns/${o!.id}?tab=sends`, title: `The email provider refused a message in ${o!.name}`, key: `failed:${c.id}` });
        }
        await record(tx, SYSTEM, e.outcome === 'retry' ? 'send.put_back' : 'send.failed', c.id, { code });
      });
      if (e.outcome === 'retry') break;
    }
  }
  return sent;
}

/** Finds sends that a stopped process left behind. The tool never sends them again by itself. */
export async function findUnclear(leaseSeconds = LEASE_SECONDS) {
  return asSystem(async (tx) => {
    const rows = await tx.rows(`select id from send where status='sending' and claimed_at < clock_timestamp() - make_interval(secs => $1) for update skip locked`, [leaseSeconds]);
    for (const r of rows) await markUnknown(tx, r.id, 'process_stopped');
    return rows.length;
  });
}

export async function resolveUnclear(userId: string, sendId: string, answer: 'was_sent' | 'send_again') {
  await asStaff(userId, async (tx) => {
    const n = await tx.count(answer === 'was_sent'
      ? `update send set status='sent', sent_at=coalesce(sent_at, claimed_at), resolved_by=$2 where id=$1 and status in ('unknown')`
      : `update send set status='scheduled', due_at=$3, resolved_by=$2, detail=null where id=$1 and status in ('unknown','failed')`, answer === 'was_sent' ? [sendId, userId] : [sendId, userId, now()]);
    if (!n) throw new UserError('This message does not need a decision, or you do not have access to it.', 409);
    await record(tx, { kind: 'staff', id: userId }, 'send.resolved', sendId, { answer });
  });
  if (answer === 'was_sent') await asSystem((tx) => scheduleNext(tx, sendId));
}

export type MailEvent = { type: 'sent' | 'delivered' | 'bounced' | 'complaint'; permanent?: boolean; sendId: string | null; providerId: string | null; code?: string };
/** Applies a report from the email provider. A repeat of the same report changes nothing. */
export async function applyMailEvent(ev: MailEvent) {
  await asSystem(async (tx) => {
    const s = await tx.one(`select s.*, i.person_id, i.enrollment_id, p.email, a.name as account_name, a.lead_id from send s join invitation i on i.id=s.invitation_id join person p on p.id=i.person_id join account a on a.id=i.account_id
      where ${ev.sendId ? 's.id=$1' : 's.provider_id=$1'} for update of s`, [ev.sendId ?? ev.providerId]);
    if (!s) return;
    if (ev.type === 'sent' || ev.type === 'delivered') {
      if (['bounced', 'delivered'].includes(s.status)) return;
      if (ev.type === 'sent' && s.status === 'sent') return;
      await tx.rows(`update send set status=$2, sent_at=coalesce(sent_at, claimed_at), provider_id=coalesce(provider_id,$3), detail=null where id=$1`, [s.id, ev.type, ev.providerId]);
      await record(tx, SYSTEM, `send.${ev.type}`, s.id);
      // The report proves that an unclear message left, so the schedule can continue.
      await scheduleNext(tx, s.id);
    } else if (ev.type === 'bounced') {
      if (!ev.permanent) { await tx.rows('update send set detail=$2 where id=$1', [s.id, 'delayed']); return; }
      if (s.status === 'bounced') return;
      await tx.rows(`update send set status='bounced', sent_at=coalesce(sent_at, claimed_at), detail=$2 where id=$1`, [s.id, 'address_failed']);
      await tx.rows('update person set bounced_at=$2 where id=$1', [s.person_id, now()]);
      await stopInvitation(tx, s.invitation_id, 'address_bounced');
      await notify(tx, { user: s.lead_id, kind: 'replacement', account: s.account_id, path: `/approvals/${s.enrollment_id}`, title: `An email to ${s.account_name} did not arrive. Name another contact.`, key: `bounce:${s.id}` });
      await record(tx, SYSTEM, 'send.bounced', s.id);
    } else {
      await addOptOut(tx, s.email, 'complaint');
      await stopInvitation(tx, s.invitation_id, 'opted_out');
      await record(tx, SYSTEM, 'optout.added', s.person_id, { source: 'complaint' });
    }
  });
}
export const addOptOut = (tx: Tx, email: string, source: 'recipient' | 'mail_program' | 'staff' | 'complaint', by: string | null = null) =>
  tx.rows('insert into opt_out(email_hash,email,source,created_by,created_at) values ($1,$2,$3,$4,$5) on conflict do nothing', [addressHash(email), email, source, by, now()]);

/** Stops all active invitations for people on the opt-out list. */
export async function applyOptOuts() {
  await asSystem(async (tx) => {
    for (const i of await tx.rows(`select i.id, i.campaign_id, p.email, p.source_opted_out from invitation i join person p on p.id=i.person_id
      where i.status='active' and exists (select 1 from send s where s.invitation_id=i.id and s.status='scheduled')`))
      if (i.source_opted_out || (i.email && (await isOptedOut(tx, i.email, i.campaign_id)))) await stopInvitation(tx, i.id, 'opted_out');
  });
}
