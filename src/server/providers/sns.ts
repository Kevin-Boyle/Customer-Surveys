import { createVerify } from 'node:crypto';
import { asSystem } from '../db.ts';
import { setting } from '../settings.ts';
import { applyMailEvent, type MailEvent } from '../engine/sender.ts';

const HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;
const certs = new Map<string, string>();
export type SnsMessage = Record<string, string>;

function amazonUrl(raw: string) {
  const u = new URL(raw);
  if (u.protocol !== 'https:' || !HOST.test(u.hostname)) throw new Error('not_amazon');
  return u.toString();
}
export function signedText(m: SnsMessage) {
  const keys = m.Type === 'Notification' ? ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'] : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  return keys.filter((k) => m[k] !== undefined && m[k] !== null).map((k) => `${k}\n${m[k]}\n`).join('');
}
export async function verifySns(m: SnsMessage, getCert: (url: string) => Promise<string> = async (u) => (await fetch(u, { signal: AbortSignal.timeout(5000), redirect: 'error' })).text()) {
  const url = amazonUrl(m.SigningCertURL);
  let cert = certs.get(url);
  if (!cert) { cert = await getCert(url); certs.set(url, cert); }
  return createVerify(m.SignatureVersion === '2' ? 'RSA-SHA256' : 'RSA-SHA1').update(signedText(m)).verify(cert, m.Signature, 'base64');
}

export function readSesEvent(json: any): MailEvent | null {
  const base = { sendId: json?.mail?.tags?.send_id?.[0] ?? null, providerId: json?.mail?.messageId ?? null };
  if (base.sendId && !/^[0-9a-f-]{36}$/.test(base.sendId)) return null;
  if (!base.sendId && !base.providerId) return null;
  switch (json.eventType) {
    case 'Send': return { ...base, type: 'sent' };
    case 'Delivery': return { ...base, type: 'delivered' };
    case 'Bounce': return { ...base, type: 'bounced', permanent: json.bounce?.bounceType === 'Permanent' };
    case 'Reject': return { ...base, type: 'bounced', permanent: true };
    case 'Complaint': return { ...base, type: 'complaint' };
    default: return null;
  }
}

export async function receiveSns(m: SnsMessage, getCert?: (url: string) => Promise<string>) {
  const { snsTopicArn } = await asSystem((tx) => setting(tx, 'email'));
  if (!snsTopicArn || m.TopicArn !== snsTopicArn) return false;
  if (!(await verifySns(m, getCert))) return false;
  if (m.Type === 'SubscriptionConfirmation') { await fetch(amazonUrl(m.SubscribeURL), { signal: AbortSignal.timeout(10_000) }); return true; }
  if (m.Type !== 'Notification') return true;
  const ev = readSesEvent(JSON.parse(m.Message));
  if (ev) await applyMailEvent(ev);
  return true;
}
