import type { Tx } from '../db.ts';
import { asSystem } from '../db.ts';
import { config, isDemo } from '../config.ts';
import { readSecret, setting } from '../settings.ts';

export type Mail = { sendId: string | null; to: string; fromName: string; from: string; replyTo?: string; subject: string; html: string; text: string; headers?: Record<string, string> };
/** rejected: the provider refused it. retry: the message certainly did not leave. unclear: it is not known. */
export class MailError extends Error {
  outcome: 'rejected' | 'retry' | 'unclear';
  constructor(outcome: MailError['outcome'], message: string) { super(message); this.outcome = outcome; }
}
export interface Mailer { name: string; send(m: Mail): Promise<{ providerId: string }> }

export const captureMailer: Mailer = {
  name: 'capture',
  async send(m) {
    const row = await asSystem((tx) => tx.one('insert into captured_mail(send_id,recipient,subject,html,body,headers) values ($1,$2,$3,$4,$5,$6) returning id',
      [m.sendId, m.to, m.subject, m.html, m.text, JSON.stringify(m.headers ?? {})]));
    return { providerId: `captured-${row!.id}` };
  },
};

// These errors happen before the connection carries any data, so the message did not leave.
const NEVER_SENT = new Set(['ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);

async function sesMailer(tx: Tx): Promise<Mailer> {
  const s = await setting(tx, 'email');
  const { SESv2Client, SendEmailCommand } = await import('@aws-sdk/client-sesv2');
  // The SDK must not retry. A retry after a timeout can send a second copy.
  const client = new SESv2Client({ region: config.awsRegion ?? undefined, maxAttempts: 1, requestHandler: { requestTimeout: 20_000, connectionTimeout: 5_000 } });
  return {
    name: 'ses',
    async send(m) {
      try {
        const out = await client.send(new SendEmailCommand({
          FromEmailAddress: `${quoteName(m.fromName)} <${m.from}>`, ReplyToAddresses: m.replyTo ? [m.replyTo] : undefined,
          Destination: { ToAddresses: [m.to] }, ConfigurationSetName: s.configurationSet || undefined,
          EmailTags: m.sendId ? [{ Name: 'send_id', Value: m.sendId }] : undefined,
          Content: { Simple: {
            Subject: { Data: m.subject, Charset: 'UTF-8' },
            Body: { Html: { Data: m.html, Charset: 'UTF-8' }, Text: { Data: m.text, Charset: 'UTF-8' } },
            Headers: Object.entries(m.headers ?? {}).map(([Name, Value]) => ({ Name, Value })),
          } },
        }));
        return { providerId: out.MessageId ?? 'ses-no-id' };
      } catch (e: any) {
        const status = e?.$metadata?.httpStatusCode as number | undefined;
        if (status === 429 || e?.name === 'TooManyRequestsException' || NEVER_SENT.has(e?.code)) throw new MailError('retry', e.name ?? 'throttled');
        if (status && status >= 400 && status < 500) throw new MailError('rejected', e.name ?? String(status));
        throw new MailError('unclear', e?.name ?? 'no answer');
      }
    },
  };
}

async function smtpMailer(tx: Tx): Promise<Mailer> {
  const s = await setting(tx, 'email');
  const pass = await readSecret(tx, 'smtp_password');
  const nodemailer = await import('nodemailer');
  const t = nodemailer.default.createTransport({
    host: s.smtpHost, port: s.smtpPort, secure: s.smtpPort === 465, requireTLS: s.smtpPort !== 465 && s.smtpHost !== 'localhost',
    auth: s.smtpUser ? { user: s.smtpUser, pass: pass ?? '' } : undefined, connectionTimeout: 5_000, socketTimeout: 20_000,
  });
  return {
    name: 'smtp',
    async send(m) {
      try {
        const out = await t.sendMail({ from: { name: m.fromName, address: m.from }, to: m.to, replyTo: m.replyTo, subject: m.subject, html: m.html, text: m.text, headers: m.headers, messageId: m.sendId ? `<${m.sendId}@${m.from.split('@')[1]}>` : undefined });
        return { providerId: out.messageId };
      } catch (e: any) {
        if (e.responseCode >= 500) throw new MailError('rejected', String(e.responseCode));
        if (e.responseCode >= 400 || e.code === 'EAUTH' || NEVER_SENT.has(e.code)) throw new MailError('retry', String(e.responseCode ?? e.code));
        throw new MailError('unclear', e.code ?? 'no answer');
      }
    },
  };
}
export const quoteName = (n: string) => `"${n.replace(/[^\p{L}\p{N} .,'&-]/gu, '').slice(0, 80)}"`;

/** The demo can only capture mail. No setting can change this. */
export async function mailer(): Promise<Mailer> {
  if (isDemo) return captureMailer;
  return asSystem(async (tx) => {
    const s = await setting(tx, 'email');
    if (s.provider === 'ses') return sesMailer(tx);
    if (s.provider === 'smtp') return smtpMailer(tx);
    return captureMailer;
  });
}
