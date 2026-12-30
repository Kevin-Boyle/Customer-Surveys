import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { asSystem } from '../db.ts';
import { config, isDemo } from '../config.ts';
import { randomToken, sameText, sha256 } from '../crypto.ts';
import { record } from '../history.ts';
import { readSecret, setting } from '../settings.ts';
import { UserError } from '../engine/campaigns.ts';

const secure = config.publicUrl.startsWith('https://');
const NAME = secure ? '__Host-cs' : 'cs', FLOW = secure ? '__Host-cs-flow' : 'cs-flow';
const cookie = { path: '/', httpOnly: true, secure, sameSite: 'lax' as const };
export type User = { id: string; email: string; name: string; role: string; can_approve_quotes: boolean; can_approve_gifts: boolean };
declare module 'fastify' { interface FastifyRequest { user: User } }

export async function signIn(reply: FastifyReply, userId: string, method: string) {
  const token = randomToken();
  await asSystem(async (tx) => {
    await tx.rows(`insert into session(token_hash,user_id,expires_at) values ($1,$2,now()+interval '12 hours')`, [sha256(token), userId]);
    await record(tx, { kind: 'staff', id: userId }, 'staff.signed_in', userId, { method });
  });
  reply.setCookie(NAME, token, { ...cookie, maxAge: 12 * 3600 });
}
export async function currentUser(req: FastifyRequest): Promise<User | undefined> {
  const token = req.cookies[NAME];
  if (!token) return;
  return asSystem((tx) => tx.one<User>(`select u.id, u.email, u.name, u.role, u.can_approve_quotes, u.can_approve_gifts from session s join app_user u on u.id=s.user_id where s.token_hash=$1 and s.expires_at > now() and u.active`, [sha256(token)]));
}
export async function requireUser(req: FastifyRequest) {
  const u = await currentUser(req);
  if (!u) throw new UserError('Sign in to continue.', 401);
  req.user = u;
}

async function oidc() {
  const s = await asSystem(async (tx) => ({ o: await setting(tx, 'oidc'), secret: await readSecret(tx, 'oidc_client_secret') }));
  if (!s.o.enabled || !s.secret) return null;
  const client = await import('openid-client');
  const issuer = new URL(s.o.issuer);
  // Plain http is possible only for a sign-in service on this same computer, for a local trial.
  const local = issuer.protocol === 'http:' && issuer.hostname === 'localhost';
  return { client, conf: await client.discovery(issuer, s.o.clientId, s.secret, undefined, local ? { execute: [client.allowInsecureRequests] } : undefined) };
}
const redirect_uri = config.publicUrl + '/auth/callback';
/** Accept a path in this tool only. This stops a sign-in link that sends the person to another site. */
export const safePath = (p: unknown) => (typeof p === 'string' && /^\/(?![/\\])[\w\-./?=&%]*$/.test(p) ? p : '/');

export function authRoutes(app: FastifyInstance) {
  const tight = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };
  app.get('/api/auth/options', async () => {
    const users = isDemo ? await asSystem((tx) => tx.rows('select id, name, role from app_user where active order by array_position(array[\'campaign_owner\',\'account_lead\',\'manager\',\'administrator\'], role), name')) : [];
    const sso = !isDemo && (await asSystem((tx) => setting(tx, 'oidc'))).enabled;
    return { demo: isDemo, users, sso, setup: !isDemo && !!config.setupToken };
  });
  app.post('/api/auth/demo', tight, async (req, reply) => {
    if (!isDemo) throw new UserError('Not found.', 404);
    const { id } = z.object({ id: z.uuid() }).parse(req.body);
    if (!(await asSystem((tx) => tx.one('select 1 from app_user where id=$1 and active', [id])))) throw new UserError('No such person.', 404);
    await signIn(reply, id, 'demo');
    return { ok: true };
  });
  // The setup code lets the first administrator in before company sign-on works.
  app.post('/api/auth/setup', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = z.object({ code: z.string().max(200), email: z.email(), name: z.string().min(1).max(100) }).parse(req.body);
    if (isDemo || !config.setupToken || config.setupToken.length < 20 || !sameText(b.code, config.setupToken)) throw new UserError('The setup code is wrong.', 401);
    if ((await asSystem((tx) => setting(tx, 'oidc'))).enabled) throw new UserError('Company sign-on is active. The setup code no longer works.', 403);
    const id = await asSystem(async (tx) => {
      const other = await tx.one(`select 1 from app_user where role='administrator' and email<>$1`, [b.email]);
      if (other) throw new UserError('An administrator already exists. Use the same address.', 403);
      return (await tx.one(`insert into app_user(email,name,role) values ($1,$2,'administrator') on conflict (email) do update set name=excluded.name returning id`, [b.email, b.name]))!.id;
    });
    await signIn(reply, id, 'setup_code');
    return { ok: true };
  });
  app.get('/auth/start', tight, async (req, reply) => {
    const o = await oidc();
    if (!o) return reply.redirect('/');
    const verifier = o.client.randomPKCECodeVerifier(), state = o.client.randomState(), nonce = o.client.randomNonce();
    reply.setCookie(FLOW, JSON.stringify({ verifier, state, nonce, to: safePath((req.query as any).to) }), { ...cookie, maxAge: 600, signed: true });
    return reply.redirect(o.client.buildAuthorizationUrl(o.conf, { redirect_uri, scope: 'openid email profile', code_challenge: await o.client.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256', state, nonce }).href);
  });
  app.get('/auth/callback', tight, async (req, reply) => {
    const o = await oidc();
    const raw = req.unsignCookie(req.cookies[FLOW] ?? '');
    reply.clearCookie(FLOW, cookie);
    if (!o || !raw.valid || !raw.value) return reply.redirect('/?signin=expired');
    const f = JSON.parse(raw.value);
    let claims;
    try { claims = (await o.client.authorizationCodeGrant(o.conf, new URL(config.publicUrl + req.url), { pkceCodeVerifier: f.verifier, expectedState: f.state, expectedNonce: f.nonce, idTokenExpected: true })).claims(); }
    catch { return reply.redirect('/?signin=failed'); }
    // An address that the identity provider did not confirm cannot open an account.
    if (!claims || typeof claims.email !== 'string' || claims.email_verified === false) return reply.redirect('/?signin=noemail');
    const u = await asSystem((tx) => tx.one('select id from app_user where email=$1 and active', [claims.email]));
    if (!u) return reply.redirect('/?signin=unknown');
    await signIn(reply, u.id, 'company');
    return reply.redirect(f.to);
  });
  app.post('/api/auth/signout', async (req, reply) => {
    const t = req.cookies[NAME];
    if (t) await asSystem((tx) => tx.rows('delete from session where token_hash=$1', [sha256(t)]));
    reply.clearCookie(NAME, cookie);
    return { ok: true };
  });
}
