process.env.MODE = 'live'; process.env.ALLOW_HTTP = 'yes'; process.env.PUBLIC_URL = 'http://localhost:8080'; process.env.SETUP_TOKEN = 'a-long-setup-code-for-tests';
import { afterAll, beforeAll, expect, test } from 'vitest';
import net from 'node:net';
import { createServer } from 'node:http';
import { createSign, generateKeyPairSync } from 'node:crypto';
import type { FastifyInstance } from 'fastify';

await import('./setup.ts');
const { asSystem } = await import('../src/server/db.ts');
const { saveSetting, saveSecret } = await import('../src/server/settings.ts');
const { mailer } = await import('../src/server/providers/email.ts');
const { addressAllowed } = await import('../src/server/engine/sender.ts');
const { moveClock } = await import('../src/server/clock.ts');
let app: FastifyInstance, n = 1;
const go = (o: any) => app.inject({ remoteAddress: `10.1.0.${n++}`, ...o, headers: { 'x-customer-surveys': '1', ...o.headers } });

/** A small mail server. It can accept, refuse or hang up after it has the message. */
let mode = 'accept'; const got: string[] = [];
const smtp = net.createServer((c) => {
  let data = false, text = ''; c.write('220 test\r\n'); c.on('error', () => {});
  c.on('data', (b) => { for (const line of String(b).split('\r\n')) {
    if (data) { if (line === '.') { data = false; got.push(text); text = ''; if (mode === 'hangup') return c.destroy(); c.write(mode === 'busy' ? '451 later\r\n' : '250 ok\r\n'); } else text += line + '\n'; continue; }
    const k = line.slice(0, 4).toUpperCase(); if (!k.trim()) continue;
    if (k === 'DATA') { data = true; c.write('354 go\r\n'); } else if (k === 'RCPT' && mode === 'refuse') c.write('550 no such address\r\n'); else if (k === 'QUIT') { c.end('221 bye\r\n'); } else c.write('250 ok\r\n');
  } });
});
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
let issuer = '', nonce = '', claims: any = {}, challenge = '', verifierSeen = '';
const b64 = (o: any) => Buffer.from(JSON.stringify(o)).toString('base64url');
const idp = createServer(async (req, res) => {
  const send = (o: any) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url!.startsWith('/.well-known')) return send({ issuer, authorization_endpoint: issuer + '/auth', token_endpoint: issuer + '/token', jwks_uri: issuer + '/jwks', response_types_supported: ['code'], id_token_signing_alg_values_supported: ['RS256'], subject_types_supported: ['public'], code_challenge_methods_supported: ['S256'] });
  if (req.url === '/jwks') return send({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: '1', alg: 'RS256', use: 'sig' }] });
  let raw = ''; for await (const c of req) raw += c; verifierSeen = new URLSearchParams(raw).get('code_verifier') ?? '';
  const t = Math.floor(Date.now() / 1000), body = `${b64({ alg: 'RS256', kid: '1' })}.${b64({ iss: issuer, aud: 'client', sub: '1', iat: t, exp: t + 300, nonce, ...claims })}`;
  send({ access_token: 'a', token_type: 'Bearer', expires_in: 300, id_token: `${body}.${createSign('RSA-SHA256').update(body).sign(privateKey, 'base64url')}` });
});
beforeAll(async () => {
  app = await (await import('../src/server/http/app.ts')).buildApp();
  await new Promise<void>((r) => smtp.listen(0, r)); await new Promise<void>((r) => idp.listen(0, () => r()));
  issuer = `http://localhost:${(idp.address() as any).port}`;
});
afterAll(() => { smtp.close(); idp.close(); });

test('a live installation has no demo doors', async () => {
  expect((await go({ url: '/api/auth/options' })).json()).toEqual({ demo: false, users: [], sso: false, setup: true });
  expect((await go({ method: 'POST', url: '/api/auth/demo', payload: { id: crypto.randomUUID() } })).statusCode).toBe(404);
  await expect(moveClock(1000)).rejects.toThrow();
  const { resetDemo } = await import('../src/server/demo/reset.ts'); await expect(resetDemo()).rejects.toThrow(/Only the demo/);
});
test('the setup code makes one administrator', async () => {
  const p = (code: string, email = 'first@co.example') => go({ method: 'POST', url: '/api/auth/setup', payload: { code, email, name: 'First Admin' } });
  expect((await p('wrong')).statusCode).toBe(401);
  const ok = await p('a-long-setup-code-for-tests'); expect(ok.statusCode).toBe(200);
  expect((await p('a-long-setup-code-for-tests', 'second@co.example')).statusCode).toBe(403);
  const cookie = String(ok.headers['set-cookie']).split(';')[0];
  expect((await go({ url: '/api/me', headers: { cookie } })).json()).toMatchObject({ testMode: true, demo: false });
  expect((await go({ method: 'POST', url: '/api/demo/clock', payload: { days: 1 }, headers: { cookie } })).statusCode).toBeGreaterThanOrEqual(400);
});
test('test mode allows only the listed addresses', () => {
  expect(addressAllowed('a@co.example', ['a@co.example'])).toBe(true); expect(addressAllowed('b@co.example', ['@co.example'])).toBe(true);
  expect(addressAllowed('b@notco.example', ['@co.example'])).toBe(false); expect(addressAllowed('b@co.example.bad', ['@co.example'])).toBe(false); expect(addressAllowed('b@co.example', [])).toBe(false);
});
test('a mail server result is accepted, refused, safe to retry, or unclear', async () => {
  await asSystem((tx) => saveSetting(tx, 'email', { provider: 'smtp', smtpHost: 'localhost', smtpPort: (smtp.address() as any).port, from: 'surveys@co.example' }));
  const m = await mailer(), mail = { sendId: '0b0f7a3e-1111-4222-8333-444455556666', to: 'ada@x.example', fromName: 'Mara', from: 'surveys@co.example', replyTo: 'mara@co.example', subject: 'Hi', html: '<p>Hi</p>', text: 'Hi', headers: { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } };
  await m.send(mail); expect(got[0]).toContain('List-Unsubscribe=One-Click'); expect(got[0]).toContain(mail.sendId);
  for (const [k, outcome] of [['refuse', 'rejected'], ['busy', 'retry'], ['hangup', 'unclear']] as const) { mode = k; await expect(m.send(mail)).rejects.toMatchObject({ outcome }); }
  mode = 'accept';
});
test('company sign-on checks the person, the request and the address', async () => {
  await asSystem(async (tx) => { await saveSetting(tx, 'oidc', { enabled: true, issuer, clientId: 'client' }); await saveSecret(tx, 'oidc_client_secret', 'x'); });
  const start = async (to = '/campaigns') => { const r = await go({ url: '/auth/start?to=' + encodeURIComponent(to) }); const u = new URL(String(r.headers.location)); nonce = u.searchParams.get('nonce')!; challenge = u.searchParams.get('code_challenge')!; return { state: u.searchParams.get('state')!, cookie: String(r.headers['set-cookie']).split(';')[0] }; };
  const back = async (f: any, state = f.state) => String((await go({ url: `/auth/callback?code=c&state=${state}`, headers: { cookie: f.cookie } })).headers.location);
  claims = { email: 'First@co.example', email_verified: true };
  expect(await back(await start())).toBe('/campaigns');
  expect(verifierSeen.length).toBeGreaterThan(40); expect(challenge.length).toBeGreaterThan(40);
  expect(await back(await start('//bad.example'))).toBe('/');
  expect(await back(await start(), 'other')).toBe('/?signin=failed');
  const f = await start(); nonce = 'old'; expect(await back(f)).toBe('/?signin=failed');
  claims = { email: 'first@co.example', email_verified: false }; expect(await back(await start())).toBe('/?signin=noemail');
  claims = { email: 'stranger@co.example', email_verified: true }; expect(await back(await start())).toBe('/?signin=unknown');
  expect((await go({ method: 'POST', url: '/api/auth/setup', payload: { code: 'a-long-setup-code-for-tests', email: 'first@co.example', name: 'F' } })).statusCode).toBe(403);
});
test('when Slack fails three times, the person gets an email', async () => {
  const { runJobs } = await import('../src/server/engine/jobs.ts'), { notify } = await import('../src/server/engine/notify.ts');
  await asSystem(async (tx) => {
    await saveSetting(tx, 'slack', { enabled: true }); await saveSecret(tx, 'slack_bot_token', 'x');
    const u = (await tx.one(`select id from app_user limit 1`))!;
    await notify(tx, { user: u.id, kind: 'approval', path: '/approvals/1', title: 'Decide on the survey for Northstar', key: 'k1' });
  });
  const old = globalThis.fetch; let tries = 0; const before = got.length;
  globalThis.fetch = (async () => { tries++; return new Response('{"ok":false,"error":"internal_error"}'); }) as typeof fetch;
  try { for (let i = 0; i < 4; i++) { await runJobs(); await asSystem((tx) => tx.rows(`update job set run_at=now() - interval '1 second' where done_at is null`)); } } finally { globalThis.fetch = old; }
  expect(tries).toBe(3); expect(got.length).toBe(before + 1); expect(got.at(-1)).toContain('Decide on the survey for Northstar');
});
