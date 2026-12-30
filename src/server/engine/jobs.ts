import type { Tx } from '../db.ts';
import { asSystem } from '../db.ts';
import { now } from '../clock.ts';
import { config } from '../config.ts';
import { record, SYSTEM } from '../history.ts';
import { readSecret, setting } from '../settings.ts';
import { isBlank, say, type SurveyDefinition } from '../../shared/survey.ts';
import { reader } from '../providers/reader.ts';
import { giftProvider } from '../providers/gifts.ts';
import { mailer } from '../providers/email.ts';
import { slackMessage, slackUserId } from '../providers/slack.ts';
import { layout } from './mail.ts';
import { POLICY, runEligibility, UserError } from './campaigns.ts';
import { addJob, notify } from './notify.ts';
import { requestCode } from './respond.ts';

type Job = { id: number; kind: string; payload: any; attempts: number };
const MAX_ATTEMPTS = 8;

async function loadResponse(tx: Tx, invitationId: string) {
  return tx.one(`select r.*, i.campaign_id, i.person_id, a.name as account_name, a.lead_id, c.policy, c.owner_id as campaign_owner, v.definition from response r join invitation i on i.id=r.invitation_id
    join account a on a.id=r.account_id join campaign c on c.id=i.campaign_id join survey_version v on v.id=i.survey_version_id where r.invitation_id=$1`, [invitationId]);
}

export async function raiseAlert(tx: Tx, r: any, a: { questionId: string; kind: 'low_score' | 'comment'; category: string; quoted: string | null }) {
  const owner = r.lead_id ?? r.campaign_owner;
  const row = await tx.one(`insert into alert(account_id,response_id,question_id,kind,category,quoted,owner_id,due_at,created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
    on conflict (response_id,question_id,kind) do nothing returning id`, [r.account_id, r.id, a.questionId, a.kind, a.category, a.quoted, owner, new Date(+now() + ({ ...POLICY, ...r.policy }).alertHours * 36e5), now()]);
  if (!row) return;
  await record(tx, SYSTEM, 'alert.opened', row.id, { kind: a.kind, category: a.category });
  await notify(tx, { user: owner, kind: 'alert', account: r.account_id, path: `/alerts/${row.id}`, title: `Unhappy customer at ${r.account_name}`, key: `alert:${row.id}` });
}

/** Raises alerts for low scores and puts written answers in line for reading. The alerts do not use AI. */
async function examine(tx: Tx, r: any) {
  const def = r.definition as SurveyDefinition;
  const answers = await tx.rows('select question_id, value from answer where response_id=$1 and on_path', [r.id]);
  for (const a of answers) {
    const q = def.questions.find((x) => x.id === a.question_id);
    if (!q || isBlank(a.value)) continue;
    const limit = q.alertAtOrBelow ?? (q.type === 'nps' ? 6 : undefined);
    if (limit !== undefined && typeof a.value === 'number' && a.value <= limit) await raiseAlert(tx, r, { questionId: q.id, kind: 'low_score', category: 'low_score', quoted: String(a.value) });
    if (q.type === 'long_text' || q.type === 'short_text') {
      await tx.rows('insert into comment_reading(response_id,question_id,account_id) values ($1,$2,$3) on conflict do nothing', [r.id, q.id, r.account_id]);
      await addJob(tx, 'read_comment', { response: r.id, question: q.id }, `read:${r.id}:${q.id}`);
    }
  }
}

/** Marks answers that came very fast or match another reply. A person decides what to do with them. */
async function flagOdd(tx: Tx, r: any) {
  const answers = await tx.rows('select question_id, value from answer where response_id=$1 and on_path order by question_id', [r.id]);
  const seconds = (+new Date(r.submitted_at) - +new Date(r.opened_at)) / 1000;
  let flag: string | null = null;
  if (answers.length >= 3 && seconds < answers.length * 1.5) flag = 'very_fast';
  const text = JSON.stringify(answers);
  const others = await tx.rows(`select (select json_agg(json_build_object('question_id',a.question_id,'value',a.value) order by a.question_id) from answer a where a.response_id=o.id and a.on_path) as all_answers
    from response o join invitation i on i.id=o.invitation_id where i.campaign_id=$1 and o.id<>$2 and o.status='submitted' and o.submitted_at > $3::timestamptz - interval '7 days'`, [r.campaign_id, r.id, now()]);
  const hasText = answers.some((a) => typeof a.value === 'string' && a.value.length > 20);
  if (hasText && others.some((o) => JSON.stringify(o.all_answers) === text)) flag = 'same_as_another';
  if (flag) { await tx.rows('update response set flag=$2 where id=$1', [r.id, flag]); await record(tx, SYSTEM, 'response.flagged', r.id, { flag }); }
}

const handlers: Record<string, (p: any, job: Job) => Promise<void>> = {
  async evaluate(p) { await runEligibility(p.campaign); },
  async sync() { const { syncSalesforce } = await import('../providers/salesforce.ts'); await syncSalesforce(); },
  async response_submitted(p) {
    await asSystem(async (tx) => {
      const r = await loadResponse(tx, p.invitation);
      if (!r) return;
      await flagOdd(tx, r);
      await examine(tx, r);
      await tx.rows(`update send set status='cancelled', detail='finished' where invitation_id=$1 and status='scheduled'`, [p.invitation]);
    });
  },
  // A person can give a low score and then leave. This job looks at the answers after one hour.
  async response_idle(p) { await asSystem(async (tx) => { const r = await loadResponse(tx, p.invitation); if (r?.status === 'partial') await examine(tx, r); }); },
  async survey_code_mail(p) {
    const code = await requestCode(p.invitation);
    const m = await asSystem(async (tx) => ({
      who: await tx.one('select p.email from invitation i join person p on p.id=i.person_id where i.id=$1', [p.invitation]),
      brand: await setting(tx, 'brand'), email: await setting(tx, 'email'), company: await setting(tx, 'company'),
    }));
    if (!m.who?.email) return;
    const { addressAllowed } = await import('./sender.ts');
    if (config.mode === 'live' && m.company.testMode && !addressAllowed(m.who.email, m.company.allowedAddresses)) return;
    const { html, text } = layout({ brand: m.brand, body: `Your code is ${code}.\n\nEnter it on the survey page to open your saved answers. It works for 15 minutes.\n\nIf you did not ask for a code, ignore this message.` });
    await (await mailer()).send({ sendId: null, to: m.who.email, fromName: m.brand.companyName, from: m.email.from || 'surveys@demo.invalid', subject: 'Your survey code', html, text });
  },
  async read_comment(p) {
    const work = await asSystem(async (tx) => {
      const c = await tx.one(`select cr.*, a.value, a.on_path, i.id as invitation from comment_reading cr join answer a on a.response_id=cr.response_id and a.question_id=cr.question_id
        join response r on r.id=cr.response_id join invitation i on i.id=r.invitation_id where cr.response_id=$1 and cr.question_id=$2 and cr.status <> 'read'`, [p.response, p.question]);
      if (!c || !c.on_path || typeof c.value !== 'string') return null;
      const r = await loadResponse(tx, c.invitation);
      return { c, r, reader: await reader(tx), themes: (await setting(tx, 'company')).themes };
    });
    // When AI is off, the comment stays in the waiting list and people can still read it.
    if (!work?.reader) return;
    const q = (work.r.definition as SurveyDefinition).questions.find((x) => x.id === p.question)!;
    const out = await work.reader.read({ question: say(q.text), comment: work.c.value, themes: work.themes });
    await asSystem(async (tx) => {
      await tx.rows(`update comment_reading set status='read', sentiment=$3, concern=$4, evidence=$5, themes=$6, reader=$7, read_at=$8 where response_id=$1 and question_id=$2`,
        [p.response, p.question, out.sentiment, out.concern, out.evidence, out.themes, work.reader!.name, now()]);
      if (out.concern !== 'none') await raiseAlert(tx, work.r, { questionId: p.question, kind: 'comment', category: out.concern, quoted: out.evidence });
    });
  },
  async notice_deliver(p, job) {
    const n = await asSystem(async (tx) => ({
      row: await tx.one('select n.*, u.email, u.name, u.slack_user_id, u.active from notice n join app_user u on u.id=n.user_id where n.id=$1', [p.notice]),
      slack: (await setting(tx, 'slack')).enabled ? await readSecret(tx, 'slack_bot_token') : null, brand: await setting(tx, 'brand'), email: await setting(tx, 'email'),
    }));
    if (!n.row?.active) return;
    const url = config.publicUrl + n.row.path;
    if (n.slack && config.mode === 'live') {
      try {
        const id = n.row.slack_user_id ?? (await slackUserId(n.slack, n.row.email));
        if (id) {
          if (!n.row.slack_user_id) await asSystem((tx) => tx.rows('update app_user set slack_user_id=$2 where id=$1', [n.row.user_id, id]));
          return await slackMessage(n.slack, id, { title: n.row.title, url });
        }
      } catch (e) { if (job.attempts < 3) throw e; } // After three failures, the person gets an email.
    }
    const { html, text } = layout({ brand: n.brand, body: `${n.row.title}.\n\nSign in to see the details and choose what to do. Opening this link does not change anything.`, button: { label: 'Open Customer Surveys', url } });
    await (await mailer()).send({ sendId: null, to: n.row.email, fromName: 'Customer Surveys', from: n.email.from || 'surveys@demo.invalid', subject: n.row.title.replace(/[\r\n]+/g, ' '), html, text });
  },
  async reward_order(p, job) {
    const w = await asSystem(async (tx) => ({
      r: await tx.one(`select w.*, p.name, p.email, r.flag, r.flag_cleared_by from reward w join person p on p.id=w.person_id join response r on r.invitation_id=w.invitation_id where w.invitation_id=$1`, [p.invitation]),
      provider: await giftProvider(tx),
    }));
    if (!w.r || !['accepted', 'failed'].includes(w.r.status) || !w.r.email) return;
    if (!w.provider) throw new Error('no_gift_provider');
    try {
      const o = await w.provider.order({ orderKey: w.r.order_key, choice: w.r.choice, name: w.r.name ?? 'Customer', email: w.r.email, amountCents: w.r.amount_cents, currency: w.r.currency });
      await asSystem(async (tx) => {
        await tx.rows('update reward set status=$2, provider_order_id=$3, detail=null, updated_at=$4 where invitation_id=$1', [p.invitation, o.state, o.id, now()]);
        await record(tx, SYSTEM, 'gift.ordered', p.invitation, { state: o.state });
      });
    } catch (e: any) {
      if (job.attempts >= MAX_ATTEMPTS) await asSystem((tx) => tx.rows(`update reward set status='failed', detail=$2, updated_at=$3 where invitation_id=$1`, [p.invitation, String(e.message).slice(0, 100), now()]));
      throw e;
    }
  },
};

export async function runJobs(limit = 200) {
  let done = 0;
  for (let i = 0; i < limit; i++) {
    const job = await asSystem((tx) => tx.one<Job>(`update job set attempts=attempts+1, locked_until=clock_timestamp()+interval '5 minutes' where id=(select id from job
      where done_at is null and failed_at is null and run_at <= $1 and (locked_until is null or locked_until < clock_timestamp()) order by run_at, id limit 1 for update skip locked) returning id, kind, payload, attempts`, [now()]));
    if (!job) break;
    try {
      if (!handlers[job.kind]) throw new Error('unknown_job');
      await handlers[job.kind](job.payload, job);
      await asSystem((tx) => tx.rows('update job set done_at=now(), locked_until=null, last_error=null where id=$1', [job.id]));
      done++;
    } catch (e: any) {
      // An outside service can also answer 429. That call must run again, so only our own errors stop here.
      const dead = job.attempts >= MAX_ATTEMPTS || (e instanceof UserError && [404, 429].includes(e.status));
      const wait = Math.min(6 * 3600, 30 * 2 ** job.attempts);
      console.error(JSON.stringify({ level: 'error', msg: 'job failed', job: job.kind, id: job.id, attempt: job.attempts, error: String(e.message).slice(0, 200) }));
      await asSystem((tx) => tx.rows(`update job set locked_until=null, last_error=$2, run_at=$3, failed_at=case when $4 then now() end where id=$1`, [job.id, String(e.message).slice(0, 300), new Date(+now() + wait * 1000), dead]));
      if (dead && job.kind === 'read_comment') await asSystem((tx) => tx.rows(`update comment_reading set status='failed' where response_id=$1 and question_id=$2`, [job.payload.response, job.payload.question]));
    }
  }
  return done;
}

/** Orders accepted gifts. A gift for a flagged reply waits until a person looks at it. */
export async function moveGifts() {
  await asSystem(async (tx) => {
    for (const w of await tx.rows(`select w.invitation_id, r.flag, r.flag_cleared_by, w.status from reward w join response r on r.invitation_id=w.invitation_id
      where w.status in ('accepted','review') and w.provider_order_id is null
        and exists (select 1 from job j where j.unique_key='submitted:'||w.invitation_id and j.done_at is not null) for update of w skip locked`)) {
      if (w.flag && !w.flag_cleared_by) { if (w.status === 'accepted') await tx.rows(`update reward set status='review' where invitation_id=$1`, [w.invitation_id]); continue; }
      if (w.status === 'review') await tx.rows(`update reward set status='accepted' where invitation_id=$1`, [w.invitation_id]);
      await addJob(tx, 'reward_order', { invitation: w.invitation_id }, `gift:${w.invitation_id}`);
    }
  });
  const sent = await asSystem(async (tx) => ({ provider: await giftProvider(tx), rows: await tx.rows(`select invitation_id, provider_order_id from reward where status='sent' and updated_at < $1::timestamptz - interval '1 hour' order by updated_at limit 20`, [now()]) }));
  if (sent.provider) for (const r of sent.rows) {
    const o = await sent.provider.check(r.provider_order_id).catch(() => null);
    await asSystem((tx) => tx.rows('update reward set status=$2, updated_at=$3 where invitation_id=$1', [r.invitation_id, o?.state ?? 'sent', now()]));
  }
}
