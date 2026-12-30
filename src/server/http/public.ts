import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { asSurvey, asSystem } from '../db.ts';
import { config } from '../config.ts';
import { now } from '../clock.ts';
import { setting } from '../settings.ts';
import { addJob } from '../engine/notify.ts';
import * as R from '../engine/respond.ts';
import { receiveSns } from '../providers/sns.ts';

const secure = config.publicUrl.startsWith('https://');
const keyName = (id: string) => `s_${id.replace(/-/g, '').slice(0, 16)}`;
const keyOf = (req: FastifyRequest, id: string) => req.cookies[keyName(id)];
const setKey = (reply: FastifyReply, id: string, key: string) => reply.setCookie(keyName(id), key, { path: '/api/survey', httpOnly: true, secure, sameSite: 'strict', maxAge: 90 * 86400 });
type P = { token: string };

export function publicRoutes(app: FastifyInstance) {
  const limit = { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  const tight = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

  // The first page asks for this. It holds no personal data.
  app.get<{ Params: P }>('/api/survey/:token', limit, async (req) => {
    const id = await R.findInvitation(req.params.token);
    await R.countRequest(id);
    const brand = await asSurvey(id, (tx) => setting(tx, 'brand'));
    const { privacyUrl } = await asSystem((tx) => setting(tx, 'company'));
    return { brand, privacyUrl, returning: !!keyOf(req, id) };
  });
  app.post<{ Params: P }>('/api/survey/:token/viewed', limit, async (req) => { await R.markViewed(await R.findInvitation(req.params.token)); return { ok: true }; });
  app.post<{ Params: P }>('/api/survey/:token/open', limit, async (req, reply) => {
    const id = await R.findInvitation(req.params.token);
    const out = await R.open(id, keyOf(req, id));
    if ('needsCode' in out) return out;
    const { key, ...rest } = out;
    if (key) setKey(reply, id, key);
    return rest;
  });
  app.post<{ Params: P }>('/api/survey/:token/code', tight, async (req) => {
    const id = await R.findInvitation(req.params.token);
    await asSurvey(id, (tx) => addJob(tx, 'survey_code_mail', { invitation: id }, `code:${id}:${Math.floor(+now() / 30e3)}`));
    return { ok: true };
  });
  app.post<{ Params: P }>('/api/survey/:token/code/check', tight, async (req, reply) => {
    const id = await R.findInvitation(req.params.token);
    setKey(reply, id, await R.useCode(id, z.object({ code: z.string().max(10) }).parse(req.body).code));
    return { ok: true };
  });
  app.put<{ Params: P & { q: string } }>('/api/survey/:token/answers/:q', limit, async (req) => {
    const id = await R.findInvitation(req.params.token);
    await R.saveAnswer(id, keyOf(req, id), req.params.q, z.object({ value: z.unknown() }).parse(req.body).value);
    return { ok: true };
  });
  app.post<{ Params: P }>('/api/survey/:token/submit', limit, async (req) => { const id = await R.findInvitation(req.params.token); return R.submit(id, keyOf(req, id)); });
  app.post<{ Params: P }>('/api/survey/:token/quote', limit, async (req) => {
    const id = await R.findInvitation(req.params.token);
    const b = z.object({ questionId: z.string().max(40), words: z.boolean(), name: z.boolean(), title: z.boolean(), company: z.boolean() }).parse(req.body);
    return R.setQuote(id, keyOf(req, id), b.questionId, b);
  });
  app.post<{ Params: P }>('/api/survey/:token/gift', limit, async (req) => {
    const id = await R.findInvitation(req.params.token);
    return R.chooseGift(id, keyOf(req, id), z.object({ choice: z.enum(['accept', 'donate', 'decline']) }).parse(req.body).choice);
  });
  app.get('/api/unsubscribe/:token', limit, async (req) => { const id = await R.findUnsubscribe((req.params as P).token); return { brand: await asSurvey(id, (tx) => setting(tx, 'brand')) }; });
  // The page button and the button in mail programs both send this request. A plain visit to /u/ changes nothing.
  app.post<{ Params: P }>('/u/:token', limit, async (req) => {
    const id = await R.findUnsubscribe(req.params.token);
    await R.optOut(id, (req.body as any)?.['List-Unsubscribe'] === 'One-Click' ? 'mail_program' : 'recipient');
    return { ok: true };
  });
  app.post('/hooks/ses', limit, async (req, reply) => {
    let ok = false;
    try { ok = await receiveSns(typeof req.body === 'string' ? JSON.parse(req.body) : (req.body as any)); } catch { ok = false; }
    return reply.code(ok ? 200 : 403).send({ ok });
  });
}
