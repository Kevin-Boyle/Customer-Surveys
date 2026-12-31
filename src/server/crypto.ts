import { createHash, createHmac, hkdfSync, randomBytes, createCipheriv, createDecipheriv, timingSafeEqual, randomInt } from 'node:crypto';
import { config } from './config.ts';

const derive = (label: string) => Buffer.from(hkdfSync('sha256', config.masterKey, 'customer-surveys', label, 32));
const linkKey = derive('links'), secretKey = derive('secrets'), addressKey = derive('addresses');

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const randomToken = () => randomBytes(32).toString('base64url');
export const sixDigits = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
/** The link comes from the invitation ID and a key that is not in the database. The database keeps only its hash. */
export const surveyToken = (invitationId: string) => createHmac('sha256', linkKey).update('survey:' + invitationId).digest('base64url');
export const unsubscribeToken = (invitationId: string) => createHmac('sha256', linkKey).update('unsubscribe:' + invitationId).digest('base64url');
export const addressHash = (email: string) => createHmac('sha256', addressKey).update(email.trim().toLowerCase()).digest('hex');

export function encrypt(text: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', secretKey, iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}
export function decrypt(b: Buffer): string {
  const d = createDecipheriv('aes-256-gcm', secretKey, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}
export function sameText(a: string, b: string) {
  const x = Buffer.from(sha256(a)), y = Buffer.from(sha256(b));
  return timingSafeEqual(x, y);
}
