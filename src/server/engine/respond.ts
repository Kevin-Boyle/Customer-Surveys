import type { Tx } from '../db.ts';
import { asSurvey, asSystem } from '../db.ts';
import { now } from '../clock.ts';
import { record } from '../history.ts';
import { randomToken, sameText, sha256, sixDigits, surveyToken } from '../crypto.ts';
import { checkAnswer, isBlank, missingRequired, pathFor, type Answers, type SurveyDefinition } from '../../shared/survey.ts';
import { setting } from '../settings.ts';
import { addJob } from './notify.ts';
import { UserError } from './campaigns.ts';

const actor = (id: string) => ({ kind: 'respondent' as const, id });
const GONE = () => new UserError('This link does not work. It may have expired.', 404);

export async function findInvitation(token: string): Promise<string> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw GONE();
  const row = await asSurvey(null, (tx) => tx.one('select invitation_by_token($1) as id', [sha256(token)]));
  if (!row?.id) throw GONE();
  return row.id;
}
export async function findUnsubscribe(token: string): Promise<string> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw GONE();
  const row = await asSurvey(null, (tx) => tx.one('select invitation_by_unsubscribe($1) as id', [sha256(token)]));
  if (!row?.id) throw GONE();
  return row.id;
}

async function load(tx: Tx, id: string) {
  const i = await tx.one(`select i.*, r.id as response_id, r.status as response_status, r.browser_hash, r.started_at, r.opened_at from invitation i left join response r on r.invitation_id=i.id where i.id=$1`, [id]);
  if (!i) throw GONE();
  const finished = i.response_status === 'submitted';
  // A bounce or a new filter must not close a survey that is already open. An opt-out stops email, not answers.
  if (!finished && new Date(i.expires_at) <= now()) throw GONE();
  return { ...i, finished };
}

/** Counts link requests for troubleshooting. Security software opens links, so no report uses this. */
export const countRequest = (id: string) => asSurvey(id, (tx) => tx.rows('update invitation set link_requests=link_requests+1 where id=$1', [id]));
export const markViewed = (id: string) => asSurvey(id, (tx) => tx.rows('update invitation set viewed_at=coalesce(viewed_at,$2) where id=$1', [id, now()]));

async function content(tx: Tx, i: any) {
  const v = await tx.one('select definition from survey_version where id=$1', [i.survey_version_id]);
  const who = await tx.one('select p.name, a.name as company, c.sender_name from person p, account a, campaign c where p.id=$1 and a.id=$2 and c.id=$3', [i.person_id, i.account_id, i.campaign_id]);
  const answers = i.response_id ? Object.fromEntries((await tx.rows('select question_id, value from answer where response_id=$1', [i.response_id])).map((a) => [a.question_id, a.value])) : {};
  return { survey: v!.definition as SurveyDefinition, name: who!.name?.split(/\s+/)[0] ?? null, company: who!.company, sender: who!.sender_name, answers, finished: i.finished, after: i.finished ? await afterwards(tx, i, v!.definition) : null };
}

/** Starts the survey after a button press. The survey then belongs to this browser. */
export async function open(id: string, browserKey: string | undefined) {
  return asSurvey(id, async (tx) => {
    const i = await load(tx, id);
    if (!i.response_id) {
      const key = randomToken();
      const made = await tx.one(`insert into response(invitation_id,account_id,browser_hash,opened_at) values ($1,$2,$3,$4) on conflict (invitation_id) do nothing returning id`, [id, i.account_id, sha256(key), now()]);
      if (!made) return { needsCode: true as const };
      await record(tx, actor(id), 'survey.opened', id);
      return { key, ...(await content(tx, await load(tx, id))) };
    }
    if (!browserKey || !sameText(sha256(browserKey), i.browser_hash)) return { needsCode: true as const };
    return { key: null, ...(await content(tx, i)) };
  });
}

async function owned(tx: Tx, id: string, browserKey: string | undefined) {
  const i = await load(tx, id);
  if (!i.response_id || !browserKey || !sameText(sha256(browserKey), i.browser_hash)) throw new UserError('Open the survey again to continue.', 401);
  return i;
}

export async function saveAnswer(id: string, browserKey: string | undefined, questionId: string, value: unknown) {
  return asSurvey(id, async (tx) => {
    const i = await owned(tx, id, browserKey);
    // The lock makes a late save wait for a submission in another tab.
    const r = (await tx.one('select status from response where id=$1 for update', [i.response_id]))!;
    if (r.status === 'submitted') throw new UserError('You already sent this survey.', 409);
    const def = (await tx.one('select definition from survey_version where id=$1', [i.survey_version_id]))!.definition as SurveyDefinition;
    const q = def.questions.find((x) => x.id === questionId);
    if (!q) throw new UserError('This question does not exist.');
    const clean = value === null || value === '' ? '' : checkAnswer(q, value);
    if (clean === null) throw new UserError('This answer does not fit the question.');
    await tx.rows(`insert into answer(response_id,question_id,value,updated_at) values ($1,$2,$3,$4) on conflict (response_id,question_id) do update set value=excluded.value, updated_at=excluded.updated_at`, [i.response_id, questionId, JSON.stringify(clean), now()]);
    await tx.rows(`update response set status='partial', started_at=coalesce(started_at,$2), last_saved_at=$2 where id=$1`, [i.response_id, now()]);
    if (!i.started_at) {
      await record(tx, actor(id), 'survey.started', id);
      await addJob(tx, 'response_idle', { invitation: id }, `idle:${id}`, new Date(+now() + 60 * 60e3));
    }
  });
}

export async function submit(id: string, browserKey: string | undefined) {
  return asSurvey(id, async (tx) => {
    const i = await owned(tx, id, browserKey);
    const r = (await tx.one('select status from response where id=$1 for update', [i.response_id]))!;
    const def = (await tx.one('select definition from survey_version where id=$1', [i.survey_version_id]))!.definition as SurveyDefinition;
    if (r.status !== 'submitted') {
      const answers: Answers = Object.fromEntries((await tx.rows('select question_id,value from answer where response_id=$1', [i.response_id])).map((a) => [a.question_id, a.value]));
      const missing = missingRequired(def, answers);
      if (missing.length) throw Object.assign(new UserError('Some questions still need an answer.'), { missing });
      const path = pathFor(def, answers);
      // Answers on a path that the person left stay in the record, but results leave them out.
      await tx.rows('update answer set on_path = (question_id = any($2)) where response_id=$1', [i.response_id, path]);
      await tx.rows(`update response set status='submitted', submitted_at=$2, started_at=coalesce(started_at,$2) where id=$1`, [i.response_id, now()]);
      await record(tx, actor(id), 'survey.submitted', id);
      await tx.rows('select offer_gift($1,$2)', [now(), await yearlyLimit()]);
      await addJob(tx, 'response_submitted', { invitation: id }, `submitted:${id}`);
    }
    return afterwards(tx, { ...i, finished: true }, def);
  });
}
const yearlyLimit = () => asSystem(async (tx) => (await setting(tx, 'company')).giftYearlyLimitCents);

async function afterwards(tx: Tx, i: any, def: SurveyDefinition) {
  const quotable = def.questions.filter((q) => q.quotable).map((q) => q.id);
  const quotes = await tx.rows(`select a.question_id, a.value, p.use_words, p.use_name, p.use_title, p.use_company, p.withdrawn_at, p.decided_at from answer a
    left join quote_permission p on p.response_id=a.response_id and p.question_id=a.question_id where a.response_id=$1 and a.on_path and a.question_id = any($2)`, [i.response_id, quotable]);
  const gift = await tx.one('select status, choice, amount_cents, currency from reward where invitation_id=$1', [i.id]);
  return {
    quotes: quotes.filter((q) => !isBlank(q.value)).map((q) => ({ questionId: q.question_id, text: String(q.value), decided: !!q.decided_at && !q.withdrawn_at, withdrawn: !!q.withdrawn_at, words: q.use_words, name: q.use_name, title: q.use_title, company: q.use_company })),
    gift: gift ? { choice: gift.choice, amount: gift.amount_cents / 100, currency: gift.currency } : null,
  };
}

export async function setQuote(id: string, browserKey: string | undefined, questionId: string, p: { words: boolean; name: boolean; title: boolean; company: boolean }) {
  return asSurvey(id, async (tx) => {
    const i = await owned(tx, id, browserKey);
    if (!i.finished) throw new UserError('Send the survey first.', 409);
    const def = (await tx.one('select definition from survey_version where id=$1', [i.survey_version_id]))!.definition as SurveyDefinition;
    if (!def.questions.find((q) => q.id === questionId)?.quotable) throw new UserError('This answer cannot be a quote.');
    await tx.rows(`insert into quote_permission(response_id,account_id,question_id,use_words,use_name,use_title,use_company,decided_at,withdrawn_at) values ($1,$2,$3,$4,$5,$6,$7,$8,case when $4 then null else $8::timestamptz end)
      on conflict (response_id,question_id) do update set use_words=excluded.use_words, use_name=excluded.use_name, use_title=excluded.use_title, use_company=excluded.use_company, decided_at=excluded.decided_at, withdrawn_at=excluded.withdrawn_at`,
      [i.response_id, i.account_id, questionId, p.words, p.words && p.name, p.words && p.title, p.words && p.company, now()]);
    await record(tx, actor(id), p.words ? 'quote.permitted' : 'quote.refused', id, { question: questionId, name: p.name, title: p.title, company: p.company });
    return afterwards(tx, i, def);
  });
}

export async function chooseGift(id: string, browserKey: string | undefined, choice: 'accept' | 'donate' | 'decline') {
  return asSurvey(id, async (tx) => {
    const i = await owned(tx, id, browserKey);
    const n = await tx.count(`update reward set choice=$2, status=$3, updated_at=$4 where invitation_id=$1 and status='offered'`, [id, choice, choice === 'decline' ? 'declined' : 'accepted', now()]);
    if (!n) throw new UserError('You already made this choice, or no gift is available.', 409);
    await record(tx, actor(id), 'gift.chosen', id, { choice });
    const def = (await tx.one('select definition from survey_version where id=$1', [i.survey_version_id]))!.definition;
    return afterwards(tx, { ...i, finished: true }, def);
  });
}

/** Sends a code to the invited address. A person can then open saved answers in another browser. */
export async function requestCode(id: string) {
  const code = sixDigits();
  await asSurvey(id, async (tx) => {
    const i = await load(tx, id);
    if (!i.response_id) return;
    const row = await tx.one(`insert into survey_code(invitation_id,code_hash,expires_at,window_start) values ($1,$2,$3,$4)
      on conflict (invitation_id) do update set code_hash=excluded.code_hash, expires_at=excluded.expires_at, attempts=0,
        sent_count = case when survey_code.window_start < $4::timestamptz - interval '1 day' then 1 else survey_code.sent_count+1 end,
        window_start = case when survey_code.window_start < $4::timestamptz - interval '1 day' then $4 else survey_code.window_start end
      where survey_code.sent_count < 5 or survey_code.window_start < $4::timestamptz - interval '1 day' returning sent_count`,
      [id, sha256(surveyToken(id) + code), new Date(+now() + 15 * 60e3), now()]);
    if (!row) throw new UserError('Too many codes were sent today. Try again tomorrow.', 429);
    await record(tx, actor(id), 'survey.code_requested', id);
  });
  return code;
}
export async function useCode(id: string, code: string) {
  const ok = await asSurvey(id, async (tx) => {
    const row = await tx.one('update survey_code set attempts=attempts+1 where invitation_id=$1 and attempts < 5 and expires_at > $2 returning code_hash', [id, now()]);
    if (!row || !sameText(row.code_hash, sha256(surveyToken(id) + code.trim()))) return null;
    const key = randomToken();
    await tx.rows('update response set browser_hash=$2 where invitation_id=$1', [id, sha256(key)]);
    await tx.rows('update survey_code set expires_at=$2 where invitation_id=$1', [id, now()]);
    await record(tx, actor(id), 'survey.code_used', id);
    return key;
  });
  if (!ok) throw new UserError('This code is wrong or has expired.', 401);
  return ok;
}

export async function optOut(id: string, source: 'recipient' | 'mail_program') {
  const { addressHash } = await import('../crypto.ts');
  await asSurvey(id, async (tx) => {
    const p = await tx.one('select id, email from person where id=(select person_id from invitation where id=$1)', [id]);
    if (!p?.email) return;
    await tx.rows('insert into opt_out(email_hash,email,source,created_at) values ($1,$2,$3,$4) on conflict do nothing', [addressHash(p.email), p.email, source, now()]);
    await tx.rows(`update invitation set status='stopped', stop_reason='opted_out' where id=$1 and status='active'`, [id]);
    await record(tx, actor(id), 'optout.added', p.id, { source });
  });
}
