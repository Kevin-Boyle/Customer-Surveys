import type { Tx } from './db.ts';
import { decrypt, encrypt } from './crypto.ts';

export const DEFAULTS = {
  brand: { companyName: 'Your company', logo: null as string | null, primary: '#1f4f82', onPrimary: '#ffffff', background: '#ffffff', text: '#1d2433' },
  company: {
    timezone: 'America/New_York', testMode: true, allowedAddresses: [] as string[], minimumReplies: 10, retentionMonths: 24,
    giftYearlyLimitCents: 10000, privacyUrl: '', postalAddress: '',
    themes: ['Product', 'Reliability', 'Support', 'Onboarding', 'Price', 'Integrations', 'Reporting', 'Account team', 'Other'],
  },
  email: { provider: 'none' as 'none' | 'ses' | 'smtp', from: '', configurationSet: process.env.SES_CONFIGURATION_SET ?? '', snsTopicArn: process.env.SNS_TOPIC_ARN ?? '', smtpHost: '', smtpPort: 587, smtpUser: '', dkimSelectors: '' },
  salesforce: {
    enabled: false, instanceUrl: '', apiVersion: 'v64.0', maxAgeHours: 48,
    fields: { status: 'Type', product: '', region: 'BillingCountry', timezone: '', contactRole: '', contactOptOut: 'HasOptedOutOfEmail' } as Record<string, string>,
  },
  slack: { enabled: false },
  oidc: { enabled: false, issuer: '', clientId: '' },
  demo: { nextReset: '' },
  claude: { enabled: false, model: 'claude-opus-5-6' },
  gifts: { provider: 'none' as 'none' | 'tremendous', sandbox: true, fundingSourceId: 'BALANCE', campaignId: '', charityProductId: '' },
};
export type Settings = typeof DEFAULTS;
export type SecretName = 'smtp_password' | 'salesforce_client_id' | 'salesforce_client_secret' | 'slack_bot_token' | 'claude_api_key' | 'tremendous_api_key' | 'oidc_client_secret';

export async function setting<K extends keyof Settings>(tx: Tx, key: K): Promise<Settings[K]> {
  const row = await tx.one('select value from setting where key=$1', [key]);
  return { ...DEFAULTS[key], ...(row?.value ?? {}) };
}
export async function saveSetting<K extends keyof Settings>(tx: Tx, key: K, value: Partial<Settings[K]>) {
  const next = { ...(await setting(tx, key)), ...value };
  await tx.rows('insert into setting(key,value) values ($1,$2) on conflict (key) do update set value=excluded.value, updated_at=now()', [key, JSON.stringify(next)]);
  return next;
}
export async function readSecret(tx: Tx, key: SecretName) {
  const row = await tx.one('select value from secret where key=$1', [key]);
  return row ? decrypt(row.value) : null;
}
export const saveSecret = (tx: Tx, key: SecretName, value: string) =>
  tx.rows('insert into secret(key,value) values ($1,$2) on conflict (key) do update set value=excluded.value, updated_at=now()', [key, encrypt(value)]);
