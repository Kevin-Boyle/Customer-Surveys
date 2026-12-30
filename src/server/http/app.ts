import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import formbody from '@fastify/formbody';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { hkdfSync } from 'node:crypto';
import { ZodError } from 'zod';
import { config, isDemo } from '../config.ts';
import { pool } from '../db.ts';
import { refreshClock } from '../clock.ts';
import { health } from '../engine/worker.ts';
import { UserError } from '../engine/campaigns.ts';
import { authRoutes } from './auth.ts';
import { publicRoutes } from './public.ts';
import { staffRoutes } from './staff.ts';

const dist = fileURLToPath(new URL('../../../dist/', import.meta.url));
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

export async function buildApp() {
  const app = Fastify({ logger: false, bodyLimit: 1_000_000, trustProxy: config.trustProxy ? (_address: string, hop: number) => hop < config.trustProxy : false });
  await app.register(cookie, { secret: Buffer.from(hkdfSync('sha256', config.masterKey, 'customer-surveys', 'cookies', 32)).toString('hex') });
  await app.register(formbody);
  await app.register(rateLimit, { max: 600, timeWindow: '1 minute' });
  app.addContentTypeParser('text/plain', { parseAs: 'string' }, (_r, b, done) => done(null, b));

  app.addHook('onRequest', async (req, reply) => {
    reply.headers({
      'content-security-policy': CSP, 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'cross-origin-opener-policy': 'same-origin', 'permissions-policy': 'camera=(), microphone=(), geolocation=()', 'x-robots-tag': 'noindex',
      ...(config.publicUrl.startsWith('https://') ? { 'strict-transport-security': 'max-age=31536000' } : {}),
    });
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
    // A page on another site cannot set this header, so it cannot use a signed-in browser to change data.
    if (!SAFE.has(req.method) && req.url.startsWith('/api/') && req.headers['x-customer-surveys'] !== '1') throw new UserError('This request did not come from the tool.', 403);
    if (isDemo) await refreshClock();
  });
  app.addHook('onResponse', async (req, reply) => {
    // Log the route pattern, not the address. The address of a survey page holds a private link.
    if (reply.statusCode >= 500 || !SAFE.has(req.method)) console.log(JSON.stringify({ level: reply.statusCode >= 500 ? 'error' : 'info', method: req.method, route: req.routeOptions.url ?? 'none', status: reply.statusCode, ms: Math.round(reply.elapsedTime) }));
  });
  app.setErrorHandler((e: any, req, reply) => {
    if (e instanceof UserError) return reply.code(e.status).send({ error: e.message, missing: (e as any).missing });
    if (e instanceof ZodError) return reply.code(400).send({ error: `Check ${e.issues[0]?.path.join('.') || 'the form'}: ${e.issues[0]?.message}` });
    if (e.code === '42501') return reply.code(403).send({ error: 'You do not have access to this.' });
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode).send({ error: e.statusCode === 429 ? 'Too many requests. Wait a minute and try again.' : 'The request is not valid.' });
    console.error(JSON.stringify({ level: 'error', route: req.routeOptions?.url, error: String(e.message), code: e.code, at: String(e.stack).split('\n').slice(1, 4) }));
    return reply.code(500).send({ error: 'Something went wrong. Nothing was changed.' });
  });

  app.get('/health', { config: { rateLimit: false } }, async (_req, reply) => {
    try { await pool.query('select 1'); } catch { return reply.code(503).send({ ok: false }); }
    const late = config.process !== 'web' && health.lastTick > 0 && Date.now() - health.lastTick > 300_000;
    return reply.code(late ? 503 : 200).send({ ok: !late, version: config.version });
  });
  authRoutes(app); publicRoutes(app); staffRoutes(app);

  if (existsSync(dist)) {
    await app.register(fastifyStatic, { root: dist, index: false, wildcard: false, setHeaders: (res: any, path: string) => { res.header('cache-control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'); } });
    const page = (file: string) => async (_req: any, reply: any) => reply.sendFile(file);
    app.get('/s/:token', page('survey.html'));
    app.get('/u/:token', page('survey.html'));
    app.setNotFoundHandler((req, reply) => (req.method === 'GET' && !req.url.startsWith('/api/') && !req.url.startsWith('/assets/') ? reply.sendFile('index.html') : reply.code(404).send({ error: 'Not found.' })));
  }
  return app;
}
