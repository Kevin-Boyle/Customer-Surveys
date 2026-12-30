import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { asStaff, asSystem, type Tx } from '../db.ts';
import { config, isDemo } from '../config.ts';
import { now, moveClock } from '../clock.ts';
import { record } from '../history.ts';
import { DEFAULTS, saveSecret, saveSetting, setting, type SecretName } from '../settings.ts';
import * as C from '../engine/campaigns.ts';
import { UserError } from '../engine/campaigns.ts';
import { addOptOut, composeInvitation, resolveUnclear } from '../engine/sender.ts';
import { unknownFields } from '../engine/mail.ts';
import { campaignReport, reportCsv } from '../engine/report.ts';
import { listQuotes, recordUse } from '../engine/quotes.ts';
import { deletePerson, exportPerson } from '../engine/privacy.ts';
import { applyBatch, EMAIL, readFile } from '../engine/import.ts';
import { addJob } from '../engine/notify.ts';
import { health, tick } from '../engine/worker.ts';
import { findProblems, isBlank, say, type SurveyDefinition } from '../../shared/survey.ts';
import { brandProblems } from '../../shared/color.ts';
import { validZone } from '../../shared/dates.ts';
import { requireUser } from './auth.ts';
import { CHECKS } from './checks.ts';

const wide = (req: FastifyRequest) => { if (!['administrator', 'campaign_owner'].includes(req.user.role)) throw new UserError('Your role cannot do this.', 403); };
const admin = (req: FastifyRequest) => { if (req.user.role !== 'administrator') throw new UserError('Only an administrator can do this.', 403); };
const me = (req: FastifyRequest) => ({ kind: 'staff' as const, id: req.user.id });
const found = (x: any): any => { if (x === undefined) throw new UserError('This does not exist, or you do not have access to it.', 404); return x; };
const Id = z.object({ id: z.uuid() });
const idOf = (req: FastifyRequest) => Id.parse(req.params).id;

const TextS = z.record(z.string(), z.string().max(2000)).and(z.object({ en: z.string().max(2000) }));
const Definition = z.object({
  title: TextS, intro: TextS.optional(), thanks: TextS,
  questions: z.array(z.object({
    id: z.string().max(40), type: z.enum(['single', 'multiple', 'nps', 'scale5', 'scale10', 'short_text', 'long_text']), text: TextS, required: z.boolean().optional(),
    options: z.array(z.object({ id: z.string().min(1).max(40), text: TextS })).max(30).optional(), lowLabel: TextS.optional(), highLabel: TextS.optional(),
    skip: z.array(z.object({ when: z.object({ op: z.enum(['is', 'is_not', 'includes', 'at_most', 'at_least', 'blank']), value: z.union([z.string().max(40), z.number()]).optional() }), to: z.string().max(40) })).max(20).optional(),
    alertAtOrBelow: z.number().optional(), quotable: z.boolean().optional(),
  })).max(60),
});
const List = z.array(z.string().trim().min(1).max(100)).max(50).optional();
const Filters = z.object({ status: List, product: List, region: List });
const RuleS = z.discriminatedUnion('type', [
  z.object({ type: z.literal('milestone'), dateField: z.enum(['first_contract_start', 'latest_contract_start']), months: z.number().int().min(1).max(120), windowDays: z.number().int().min(1).max(180), filters: Filters }),
  z.object({ type: z.literal('everyone'), filters: Filters }),
]);
const CampaignS = z.object({
  name: z.string().trim().min(1).max(120), rule: RuleS, approvalMode: z.enum(['per_account', 'whole_list']), leaderVersionId: z.uuid().nullable(), userVersionId: z.uuid().nullable(),
  policy: z.object({ approvalDays: z.number().int().min(1).max(30), maxHoldDays: z.number().int().min(1).max(180), maxHolds: z.number().int().min(0).max(5), recontactDays: z.number().int().min(0).max(730), headsupWaitDays: z.number().int().min(0).max(30), linkDays: z.number().int().min(7).max(180), alertHours: z.number().int().min(1).max(336), sendHour: z.number().int().min(6).max(16) }),
  senderName: z.string().trim().min(1).max(80), replyTo: z.string().regex(EMAIL),
  gift: z.object({ amountCents: z.number().int().min(100).max(100000), currency: z.string().regex(/^[A-Z]{3}$/), budgetCents: z.number().int().min(0) }).nullable(),
  messages: z.array(z.object({ offsetDays: z.number().int().min(0).max(120), subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(5000) })).min(1).max(6),
});

export function staffRoutes(root: FastifyInstance) {
  root.register(async (app) => {
    app.addHook('preHandler', requireUser);

    app.get('/api/me', async (req) => asStaff(req.user.id, async (tx) => {
      const company = await setting(tx, 'company');
      return { user: req.user, demo: isDemo, now: now(), testMode: !isDemo && company.testMode, brand: await setting(tx, 'brand'), version: config.version, nextReset: isDemo ? (await setting(tx, 'demo')).nextReset || null : null,
        notices: await tx.rows('select id, kind, title, path, created_at from notice where user_id=$1 and seen_at is null order by created_at desc limit 50', [req.user.id]) };
    }));
    app.post('/api/notices/seen', async (req) => { const { ids } = z.object({ ids: z.array(z.uuid()).max(100) }).parse(req.body); await asStaff(req.user.id, (tx) => tx.rows('update notice set seen_at=$2 where id = any($1)', [ids, now()])); return { ok: true }; });
    app.get('/api/home', async (req) => asStaff(req.user.id, async (tx) => ({
      approvals: await tx.rows(`select e.id, a.name as account, e.decide_by, e.escalation, c.name as campaign from enrollment e join account a on a.id=e.account_id join campaign c on c.id=e.campaign_id where e.status='awaiting' and e.approver_id=$1 and c.approval_mode='per_account' and c.status='active' order by e.decide_by`, [req.user.id]),
      headsups: await tx.rows(`select e.id, a.name as account, c.name as campaign, e.approved_at + make_interval(days => coalesce((c.policy->>'headsupWaitDays')::int,$2)) as waits_until from enrollment e join account a on a.id=e.account_id join campaign c on c.id=e.campaign_id where e.status='approved' and e.headsup_at is null and (a.lead_id=$1 or e.approver_id=$1) and c.status='active' order by e.approved_at`, [req.user.id, C.POLICY.headsupWaitDays]),
      alerts: await tx.rows(`select al.id, a.name as account, al.category, al.quoted, al.due_at, al.escalated_at, u.name as owner from alert al join account a on a.id=al.account_id left join app_user u on u.id=al.owner_id where al.status='open' order by al.due_at limit 50`),
      unclear: await tx.rows(`select s.id, a.name as account, i.campaign_id from send s join invitation i on i.id=s.invitation_id join account a on a.id=s.account_id where s.status in ('unknown','failed') limit 50`),
      gifts: await tx.rows(`select count(*) as n from reward where status='review'`),
      fix: ['administrator', 'campaign_owner'].includes(req.user.role) ? (await missing(tx)).length : 0,
    })));

    // Approvals
    app.get('/api/approvals/:id', async (req) => asStaff(req.user.id, async (tx) => {
      const e = found(await tx.one(`select e.*, a.name as account, a.product, a.region, a.dates, a.status as account_status, l.name as lead, ap.name as approver, c.name as campaign, c.policy, c.sender_name, c.status as campaign_status, c.leader_version_id is not null as has_leader, c.user_version_id is not null as has_user from enrollment e join account a on a.id=e.account_id left join app_user l on l.id=a.lead_id left join app_user ap on ap.id=e.approver_id join campaign c on c.id=e.campaign_id where e.id=$1`, [idOf(req)]));
      const people = await tx.rows(`select ep.person_id as id, p.name, p.email, p.title, ep.audience, ep.included, ep.excluded_reason, ep.removed_reason, i.status as invitation, i.stop_reason from enrollment_person ep join person p on p.id=ep.person_id left join invitation i on i.person_id=p.id and i.campaign_id=$2 and i.enrollment_id=$1 where ep.enrollment_id=$1 order by ep.audience nulls first, p.name`, [e.id, e.campaign_id]);
      const decisions = await tx.rows(`select d.choice, d.reason, d.note, d.hold_until, d.decided_at, u.name as by from approval_decision d join app_user u on u.id=d.decided_by where d.enrollment_id=$1 order by d.id`, [e.id]);
      const first = people.find((p) => p.included)?.name?.split(' ')[0] ?? 'there';
      const brand = await setting(tx, 'brand');
      return { ...e, policy: { ...C.POLICY, ...e.policy }, people, decisions, reasons: { hold: C.HOLD_REASONS, decline: C.DECLINE_REASONS, remove: C.REMOVE_REASONS },
        draft: `Hi ${first}, in the next few days you will get a short survey from ${e.sender_name} at ${brand.companyName}. It takes about three minutes. Your answers come to me and the team that looks after your account, with your name on them, and we use them to decide what to work on. If you would rather not take part, tell me and I will take you off the list.` };
    }));
    app.post('/api/approvals/:id/decide', async (req) => {
      const b = z.discriminatedUnion('choice', [
        z.object({ choice: z.literal('approve'), coverageNote: z.string().max(500).nullish() }),
        z.object({ choice: z.literal('hold'), reason: z.string(), until: z.iso.date(), note: z.string().max(500).nullish() }),
        z.object({ choice: z.literal('decline'), reason: z.string(), note: z.string().max(500).nullish() }),
      ]).parse(req.body);
      await C.decide(req.user.id, idOf(req), b); return { ok: true };
    });
    const PersonIn = z.object({ id: z.uuid(), person: z.uuid() });
    app.post('/api/approvals/:id/people/:person/mark', async (req) => { const p = PersonIn.parse(req.params); await C.markPerson(req.user.id, p.id, p.person, z.object({ audience: z.enum(['leader', 'user', 'neither']) }).parse(req.body).audience); return { ok: true }; });
    app.post('/api/approvals/:id/people/:person/remove', async (req) => { const p = PersonIn.parse(req.params); await C.removePerson(req.user.id, p.id, p.person, z.object({ reason: z.string() }).parse(req.body).reason); return { ok: true }; });
    app.post('/api/approvals/:id/people', async (req) => C.addPerson(req.user.id, idOf(req), z.object({ email: z.string().trim().toLowerCase().regex(EMAIL, 'Enter an email address.'), name: z.string().trim().min(1).max(120), title: z.string().trim().max(120).optional(), audience: z.enum(['leader', 'user']) }).parse(req.body)));
    app.post('/api/approvals/:id/headsup', async (req) => { await C.markHeadsup(req.user.id, idOf(req), z.object({ channel: z.enum(['email', 'chat', 'text', 'call', 'meeting']) }).parse(req.body).channel); return { ok: true }; });

    // Campaigns
    app.get('/api/campaigns', async (req) => asStaff(req.user.id, (tx) => tx.rows(`select c.id, c.name, c.status, c.rule, c.approval_mode, u.name as owner, (select count(*) from enrollment e where e.campaign_id=c.id) as accounts,
      (select count(*) from enrollment e where e.campaign_id=c.id and e.status='awaiting') as awaiting, (select count(*) from invitation i join response r on r.invitation_id=i.id where i.campaign_id=c.id and r.status='submitted') as finished from campaign c join app_user u on u.id=c.owner_id order by c.created_at desc`)));
    app.get('/api/campaigns/:id', async (req) => asStaff(req.user.id, async (tx) => {
      const c = found(await tx.one('select c.*, u.name as owner from campaign c join app_user u on u.id=c.owner_id where c.id=$1', [idOf(req)]));
      return { ...c, policy: { ...C.POLICY, ...c.policy }, messages: await tx.rows('select position, offset_days, subject, body from message_step where campaign_id=$1 order by position', [c.id]) };
    }));
    const saveCampaign = async (tx: Tx, req: FastifyRequest, id: string | null) => {
      const b = CampaignS.parse(req.body);
      b.messages.forEach((m, i) => {
        const bad = unknownFields(m.subject + m.body); if (bad.length) throw new UserError(`Message ${i + 1} uses {{${bad[0]}}}, which does not exist.`);
        if (i === 0 ? m.offsetDays !== 0 : m.offsetDays < b.messages[i - 1].offsetDays + 2) throw new UserError(i === 0 ? 'The first message has day 0.' : `Message ${i + 1} must go out at least two days after the one before it.`);
      });
      for (const [v, a] of [[b.leaderVersionId, 'leader'], [b.userVersionId, 'user']] as const)
        if (v && !(await tx.one('select 1 from survey_version v join survey s on s.id=v.survey_id where v.id=$1 and v.published_at is not null and s.audience=$2', [v, a]))) throw new UserError(`Choose a published ${a} survey.`);
      const values = [b.name, JSON.stringify(b.rule), b.approvalMode, b.leaderVersionId, b.userVersionId, JSON.stringify(b.policy), b.senderName, b.replyTo, b.gift ? JSON.stringify(b.gift) : null];
      let cid = id;
      if (id) {
        const n = await tx.count(`update campaign set name=$2,rule=$3,approval_mode=$4,leader_version_id=$5,user_version_id=$6,policy=$7,sender_name=$8,reply_to=$9,gift=$10 where id=$1 and status='draft'`, [id, ...values]);
        if (!n) throw new UserError('A campaign that has started cannot change. Copy it to make a new one.', 409);
      } else cid = (await tx.one('insert into campaign(name,rule,approval_mode,leader_version_id,user_version_id,policy,sender_name,reply_to,gift,owner_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id', [...values, req.user.id]))!.id;
      await tx.rows('delete from message_step where campaign_id=$1', [cid]);
      for (const [i, m] of b.messages.entries()) await tx.rows('insert into message_step(campaign_id,position,offset_days,subject,body) values ($1,$2,$3,$4,$5)', [cid, i + 1, m.offsetDays, m.subject, m.body]);
      await record(tx, me(req), id ? 'campaign.changed' : 'campaign.created', cid);
      return { id: cid };
    };
    app.post('/api/campaigns', async (req) => { wide(req); return asStaff(req.user.id, (tx) => saveCampaign(tx, req, null)); });
    app.put('/api/campaigns/:id', async (req) => { wide(req); return asStaff(req.user.id, (tx) => saveCampaign(tx, req, idOf(req))); });
    app.post('/api/preview', async (req) => { wide(req); const rule = z.object({ rule: RuleS }).parse(req.body).rule; return asStaff(req.user.id, (tx) => C.preview(tx, rule)); });
    app.post('/api/campaigns/:id/status', async (req) => {
      wide(req);
      const { status } = z.object({ status: z.enum(['active', 'paused', 'closed']) }).parse(req.body), id = idOf(req);
      await asStaff(req.user.id, async (tx) => {
        const from = { active: ['draft', 'paused'], paused: ['active'], closed: ['active', 'paused'] }[status];
        const n = await tx.count(`update campaign set status=$2, started_at=coalesce(started_at,$3) where id=$1 and status = any($4)`, [id, status, now(), from]);
        if (!n) throw new UserError('The campaign cannot change to this state.', 409);
        // A draft can have no survey. A campaign that runs must have one.
        if (status === 'active' && !(await tx.one('select 1 from campaign where id=$1 and (leader_version_id is not null or user_version_id is not null)', [id]))) throw new UserError('Choose a survey before you start the campaign.');
        await record(tx, me(req), `campaign.${status}`, id);
      });
      if (status === 'active') await C.runEligibility(id, me(req));
      if (status === 'closed') await asSystem(async (tx) => { for (const i of await tx.rows(`select id from invitation where campaign_id=$1 and status='active'`, [id])) await C.stopInvitation(tx, i.id, 'campaign_closed'); });
      return { ok: true };
    });
    app.post('/api/campaigns/:id/approve-list', async (req) => ({ approved: await C.approveList(req.user.id, idOf(req), z.object({ note: z.string().max(500) }).parse(req.body).note) }));
    app.get('/api/campaigns/:id/eligibility', async (req) => { wide(req); return asStaff(req.user.id, async (tx) => { const c = found(await tx.one('select rule from campaign where id=$1', [idOf(req)]));
      const es = new Map((await tx.rows('select id, account_id, status from enrollment where campaign_id=$1', [idOf(req)])).map((e) => [e.account_id, e]));
      return (await C.preview(tx, c.rule)).map((r) => ({ ...r, approvalId: es.get(r.accountId)?.id ?? null, approval: es.get(r.accountId)?.status ?? null }));
    }); });
    app.get('/api/campaigns/:id/approvals', async (req) => asStaff(req.user.id, (tx) => tx.rows(`select e.id, e.account_id, a.name as account, l.name as lead, ap.name as approver, e.status, e.cohort, e.decide_by, e.escalation, e.hold_until, e.headsup_at, e.approved_at from enrollment e join account a on a.id=e.account_id left join app_user l on l.id=a.lead_id left join app_user ap on ap.id=e.approver_id where e.campaign_id=$1 order by array_position(array['awaiting','held','approved','launched','declined','cancelled'], e.status), a.name`, [idOf(req)])));
    app.get('/api/campaigns/:id/sends', async (req) => asStaff(req.user.id, (tx) => tx.rows(`select s.id, s.step, s.status, s.due_at, s.sent_at, s.claimed_at, s.detail, p.name as person, p.email, a.name as account, i.audience from send s join invitation i on i.id=s.invitation_id join person p on p.id=i.person_id join account a on a.id=i.account_id where i.campaign_id=$1 order by array_position(array['unknown','failed','bounced','sending','scheduled','sent','delivered','cancelled'], s.status), s.due_at desc limit 1000`, [idOf(req)])));
    app.post('/api/sends/:id/resolve', async (req) => { wide(req); await resolveUnclear(req.user.id, idOf(req), z.object({ answer: z.enum(['was_sent', 'send_again']) }).parse(req.body).answer); return { ok: true }; });
    app.post('/api/sends/:id/reschedule', async (req) => {
      wide(req);
      const at = new Date(z.object({ at: z.iso.datetime({ offset: true }) }).parse(req.body).at);
      if (+at < +now() - 60e3) throw new UserError('Choose a time that is not in the past.');
      if (+at > +now() + 120 * 864e5) throw new UserError('Choose a time in the next 120 days.');
      return asStaff(req.user.id, async (tx) => {
        // Only a message that waits can move. A message that left, or that the tool sends now, cannot.
        if (!(await tx.count(`update send set due_at=$2 where id=$1 and status='scheduled'`, [idOf(req), at]))) throw new UserError('Only a planned message can move to a different time.', 409);
        await record(tx, me(req), 'send.rescheduled', idOf(req)); return { ok: true };
      });
    });
    app.get('/api/campaigns/:id/report', async (req) => asStaff(req.user.id, async (tx) => { found(await tx.one('select 1 from campaign where id=$1', [idOf(req)])); return campaignReport(tx, idOf(req)); }));
    app.get('/api/campaigns/:id/report.csv', async (req, reply) => {
      const csv = await asStaff(req.user.id, async (tx) => { await record(tx, me(req), 'report.exported', idOf(req)); return reportCsv(tx, idOf(req)); });
      return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="survey-report.csv"').send(csv);
    });
    app.post('/api/message-preview', async (req) => {
      const b = z.object({ subject: z.string().max(200), body: z.string().max(5000), senderName: z.string().max(80) }).parse(req.body);
      const { brand, company } = await asStaff(req.user.id, async (tx) => ({ brand: await setting(tx, 'brand'), company: await setting(tx, 'company') }));
      const m = composeInvitation({ step: b, person: { name: 'Ada Example', email: 'ada@example.com' }, accountName: 'Example Company', senderName: b.senderName, replyTo: '', from: '', brand, company, invitationId: 'preview', sendId: null });
      return { subject: m.subject, html: m.html };
    });

    // Surveys
    app.get('/api/surveys', async (req) => asStaff(req.user.id, (tx) => tx.rows(`select s.id, s.name, s.audience, (select json_agg(json_build_object('id',v.id,'version',v.version,'published',v.published_at) order by v.version desc) from survey_version v where v.survey_id=s.id) as versions from survey s order by s.created_at`)));
    app.post('/api/surveys', async (req) => {
      wide(req); const b = z.object({ name: z.string().trim().min(1).max(120), audience: z.enum(['leader', 'user']) }).parse(req.body);
      return asStaff(req.user.id, async (tx) => {
        const s = (await tx.one('insert into survey(name,audience) values ($1,$2) returning id', [b.name, b.audience]))!;
        const def: SurveyDefinition = { title: { en: b.name }, thanks: { en: 'Thank you.' }, questions: [{ id: 'recommend', type: 'nps', text: { en: 'How likely are you to recommend us to a colleague?' }, required: true, lowLabel: { en: 'Not at all likely' }, highLabel: { en: 'Extremely likely' } }] };
        const v = (await tx.one('insert into survey_version(survey_id,version,definition) values ($1,1,$2) returning id', [s.id, JSON.stringify(def)]))!;
        await record(tx, me(req), 'survey.created', s.id); return { versionId: v.id };
      });
    });
    app.get('/api/survey-versions/:id', async (req) => asStaff(req.user.id, async (tx) => { const v = found(await tx.one('select v.*, s.name, s.audience from survey_version v join survey s on s.id=v.survey_id where v.id=$1', [idOf(req)])); return { ...v, problems: findProblems(v.definition) }; }));
    app.put('/api/survey-versions/:id', async (req) => {
      wide(req); const def = Definition.parse(req.body) as SurveyDefinition, id = idOf(req);
      return asStaff(req.user.id, async (tx) => {
        const v = found(await tx.one('select * from survey_version where id=$1 for update', [id]));
        if (!v.published_at) { await tx.rows('update survey_version set definition=$2 where id=$1', [id, JSON.stringify(def)]); return { versionId: id, problems: findProblems(def) }; }
        // A published version stays as it is. The edit makes the next version.
        const open = await tx.one('select id from survey_version where survey_id=$1 and published_at is null', [v.survey_id]);
        if (open) throw new UserError('A newer draft of this survey already exists. Edit that draft.', 409);
        const n = (await tx.one('insert into survey_version(survey_id,version,definition) select $1, max(version)+1, $2 from survey_version where survey_id=$1 returning id', [v.survey_id, JSON.stringify(def)]))!;
        await record(tx, me(req), 'survey.new_version', v.survey_id); return { versionId: n.id, problems: findProblems(def) };
      });
    });
    app.post('/api/survey-versions/:id/publish', async (req) => {
      wide(req); return asStaff(req.user.id, async (tx) => {
        const v = found(await tx.one('select * from survey_version where id=$1 for update', [idOf(req)]));
        if (v.published_at) throw new UserError('This version is already published.', 409);
        const problems = findProblems(v.definition); if (problems.length) throw new UserError(problems[0].message);
        await tx.rows('update survey_version set published_at=$2, published_by=$3 where id=$1', [v.id, now(), req.user.id]);
        await record(tx, me(req), 'survey.published', v.id, { version: v.version }); return { ok: true };
      });
    });

    // Accounts and people
    app.get('/api/accounts', async (req) => asStaff(req.user.id, async (tx) => ({
      accounts: await tx.rows(`select a.id, a.external_id, a.name, a.status, a.product, a.region, a.dates, a.source_read_at, a.removed_at, u.name as lead, coalesce(p.publicity,'unknown') as publicity, coalesce(p.gifts_allowed,true) as gifts_allowed, (select count(*) from account_person x where x.account_id=a.id) as people from account a left join app_user u on u.id=a.lead_id left join account_policy p on p.account_id=a.id order by a.name`),
      missing: ['administrator', 'campaign_owner'].includes(req.user.role) ? await missing(tx) : [],
      lastImport: await tx.one('select source, finished_at, ok, counts, problems from import_run order by started_at desc limit 1'),
    })));
    app.get('/api/accounts/:id', async (req) => asStaff(req.user.id, async (tx) => {
      const a = found(await tx.one(`select a.*, u.name as lead, coalesce(p.publicity,'unknown') as publicity, p.publicity_set_at, s.name as publicity_set_by, coalesce(p.gifts_allowed,true) as gifts_allowed from account a left join app_user u on u.id=a.lead_id left join account_policy p on p.account_id=a.id left join app_user s on s.id=p.publicity_set_by where a.id=$1`, [idOf(req)]));
      return { ...a, canSetPolicy: ['administrator', 'campaign_owner'].includes(req.user.role) || req.user.can_approve_quotes || req.user.can_approve_gifts,
        people: await tx.rows(`select p.id, p.name, p.email, p.title, p.departed, p.bounced_at, p.source_opted_out, ap.role, ap.mark_source from account_person ap join person p on p.id=ap.person_id where ap.account_id=$1 order by p.name`, [a.id]),
        surveys: await tx.rows(`select c.name as campaign, e.status, e.cohort, e.id from enrollment e join campaign c on c.id=e.campaign_id where e.account_id=$1 order by e.created_at desc`, [a.id]),
        responses: await tx.rows(`select r.id, p.name as person, i.audience, r.status, r.submitted_at, r.started_at, c.name as campaign from response r join invitation i on i.id=r.invitation_id join person p on p.id=i.person_id join campaign c on c.id=i.campaign_id where r.account_id=$1 and r.started_at is not null order by r.started_at desc`, [a.id]) };
    }));
    app.put('/api/accounts/:id/policy', async (req) => {
      const b = z.object({ publicity: z.enum(['allowed', 'needs_approval', 'prohibited', 'unknown']), giftsAllowed: z.boolean() }).parse(req.body);
      return asStaff(req.user.id, async (tx) => {
        const n = await tx.count(`insert into account_policy(account_id,publicity,publicity_set_by,publicity_set_at,gifts_allowed) values ($1,$2,$3,$4,$5) on conflict (account_id) do update set publicity=excluded.publicity, publicity_set_by=excluded.publicity_set_by, publicity_set_at=excluded.publicity_set_at, gifts_allowed=excluded.gifts_allowed`, [idOf(req), b.publicity, req.user.id, now(), b.giftsAllowed]);
        await record(tx, me(req), 'account.policy_set', idOf(req), { publicity: b.publicity, gifts: b.giftsAllowed }); return { ok: n > 0 };
      });
    });
    app.post('/api/import', { bodyLimit: 21_000_000 }, async (req) => {
      wide(req); const b = z.object({ csv: z.string(), apply: z.boolean() }).parse(req.body);
      const batch = readFile(b.csv);
      return b.apply ? applyBatch(batch, me(req)) : { accounts: batch.accounts.length, contacts: batch.contacts.length, problems: batch.problems };
    });
    app.post('/api/sync', async (req) => { wide(req); await asStaff(req.user.id, (tx) => addJob(tx, 'sync', {})); return { ok: true }; });
    app.get('/api/people/:id/export', async (req, reply) => { admin(req); const x = await exportPerson(idOf(req)); await asStaff(req.user.id, (tx) => record(tx, me(req), 'person.exported', idOf(req))); return reply.header('content-disposition', 'attachment; filename="person.json"').send(x); });
    app.delete('/api/people/:id', async (req) => { admin(req); return deletePerson(idOf(req), me(req)); });
    app.get('/api/opt-outs', async (req) => { wide(req); return asStaff(req.user.id, (tx) => tx.rows('select id, email, source, created_at, source_system_updated_at from opt_out order by created_at desc limit 1000')); });
    app.post('/api/opt-outs', async (req) => {
      const { email } = z.object({ email: z.string().trim().toLowerCase().regex(EMAIL, 'Enter an email address.') }).parse(req.body);
      await asStaff(req.user.id, async (tx) => { await addOptOut(tx, email, 'staff', req.user.id); await record(tx, me(req), 'optout.added', null, { source: 'staff' }); }); return { ok: true };
    });

    // Responses, alerts, quotes and gifts
    app.get('/api/responses/:id', async (req) => asStaff(req.user.id, async (tx) => {
      const r = found(await tx.one(`select r.id, r.status, r.started_at, r.submitted_at, r.flag, r.flag_cleared_by, r.invitation_id, i.audience, p.id as person_id, p.name as person, p.title, a.id as account_id, a.name as account, c.name as campaign, v.definition, v.version from response r join invitation i on i.id=r.invitation_id join person p on p.id=i.person_id join account a on a.id=r.account_id join campaign c on c.id=i.campaign_id join survey_version v on v.id=i.survey_version_id where r.id=$1`, [idOf(req)]));
      const answers = await tx.rows(`select a.question_id, a.value, a.on_path, cr.sentiment, cr.concern, cr.evidence, cr.themes, cr.reader, cr.status as reading from answer a left join comment_reading cr on cr.response_id=a.response_id and cr.question_id=a.question_id where a.response_id=$1`, [r.id]);
      const def = r.definition as SurveyDefinition;
      return { ...r, definition: undefined, surveyTitle: say(def.title), feedback: await tx.rows('select f.body, f.logged_at, u.name as by from reply_feedback f join app_user u on u.id=f.logged_by where f.invitation_id=$1 order by f.logged_at', [r.invitation_id]),
        answers: def.questions.map((q) => { const a = answers.find((x) => x.question_id === q.id); if (!a || isBlank(a.value)) return null; const label = (id: string) => say(q.options?.find((o) => o.id === id)?.text) || id; return { id: q.id, type: q.type, text: say(q.text), value: q.options ? (Array.isArray(a.value) ? a.value.map(label).join(', ') : label(a.value)) : a.value, onPath: a.on_path, reading: a.reading ? { status: a.reading, sentiment: a.sentiment, concern: a.concern, evidence: a.evidence, themes: a.themes, reader: a.reader } : null }; }).filter(Boolean) };
    }));
    app.post('/api/responses/:id/clear-flag', async (req) => asStaff(req.user.id, async (tx) => { if (!(await tx.count('update response set flag_cleared_by=$2 where id=$1 and flag is not null', [idOf(req), req.user.id]))) throw new UserError('You cannot clear this flag.', 403); await record(tx, me(req), 'response.flag_cleared', idOf(req)); return { ok: true }; }));
    app.post('/api/invitations/:id/feedback', async (req) => asStaff(req.user.id, async (tx) => {
      const { body } = z.object({ body: z.string().trim().min(1).max(5000) }).parse(req.body);
      const i = found(await tx.one('select account_id from invitation where id=$1', [idOf(req)]));
      await tx.rows('insert into reply_feedback(invitation_id,account_id,logged_by,logged_at,body) values ($1,$2,$3,$4,$5)', [idOf(req), i.account_id, req.user.id, now(), body]);
      await record(tx, me(req), 'feedback.logged', idOf(req)); return { ok: true };
    }));
    app.get('/api/alerts', async (req) => asStaff(req.user.id, (tx) => tx.rows(`select al.*, a.name as account, u.name as owner, p.name as person, i.audience from alert al join account a on a.id=al.account_id left join app_user u on u.id=al.owner_id join response r on r.id=al.response_id join invitation i on i.id=r.invitation_id join person p on p.id=i.person_id order by al.status desc, al.due_at limit 500`)));
    app.get('/api/alerts/:id', async (req) => asStaff(req.user.id, async (tx) => found(await tx.one(`select al.*, a.name as account, u.name as owner, p.name as person, p.title, i.audience from alert al join account a on a.id=al.account_id left join app_user u on u.id=al.owner_id join response r on r.id=al.response_id join invitation i on i.id=r.invitation_id join person p on p.id=i.person_id where al.id=$1`, [idOf(req)]))));
    app.post('/api/alerts/:id/close', async (req) => asStaff(req.user.id, async (tx) => {
      const b = z.object({ outcome: z.enum(['resolved', 'plan_agreed', 'no_action_needed', 'customer_leaving', 'false_alarm']), note: z.string().trim().max(2000).nullish() }).parse(req.body);
      if (!(await tx.count(`update alert set status='closed', outcome=$2, outcome_note=$3, closed_at=$4 where id=$1 and status='open'`, [idOf(req), b.outcome, b.note || null, now()]))) throw new UserError('This alert is already closed, or you do not have access to it.', 409);
      await record(tx, me(req), 'alert.closed', idOf(req), { outcome: b.outcome }); return { ok: true };
    }));
    app.get('/api/quotes', async (req) => asStaff(req.user.id, (tx) => listQuotes(tx)));
    app.post('/api/quotes/:id/use', async (req) => { const { usedIn } = z.object({ usedIn: z.string().trim().min(1).max(300) }).parse(req.body); await asStaff(req.user.id, (tx) => recordUse(tx, req.user.id, idOf(req), usedIn)); return { ok: true }; });
    app.post('/api/quotes/:id/exception', async (req) => asStaff(req.user.id, async (tx) => {
      const { reason } = z.object({ reason: z.string().trim().min(1).max(1000) }).parse(req.body); const [q] = await listQuotes(tx, idOf(req)); found(q);
      if (q.text === null) throw new UserError('The person did not give permission. No exception can change that.', 409);
      if (q.publicity === 'prohibited') throw new UserError('The contract prohibits publicity. Change the contract first.', 409);
      await tx.rows('insert into quote_exception(permission_id,account_id,requested_by,requested_at,reason) values ($1,$2,$3,$4,$5)', [q.id, q.accountId, req.user.id, now(), reason]);
      await record(tx, me(req), 'quote.exception_asked', q.id); return { ok: true };
    }));
    app.post('/api/quote-exceptions/:id', async (req) => {
      const b = z.object({ approve: z.boolean(), expires: z.iso.date().nullish() }).parse(req.body);
      if (!req.user.can_approve_quotes) throw new UserError('You do not have the quote approval permission.', 403);
      if (b.approve && (!b.expires || b.expires <= now().toISOString().slice(0, 10))) throw new UserError('Choose an end date after today.');
      return asStaff(req.user.id, async (tx) => {
        const x = found(await tx.one('select requested_by, approved_at from quote_exception where id=$1', [idOf(req)]));
        if (x.requested_by === req.user.id) throw new UserError('Another person must approve your request.', 403);
        if (x.approved_at) throw new UserError('This request already has an answer.', 409);
        await tx.rows('update quote_exception set approved_by=$2, approved_at=$3, refused=$4, expires_on=$5 where id=$1', [idOf(req), req.user.id, now(), !b.approve, b.approve ? b.expires : null]);
        await record(tx, me(req), b.approve ? 'quote.exception_approved' : 'quote.exception_refused', idOf(req)); return { ok: true };
      });
    });
    app.get('/api/gifts', async (req) => asStaff(req.user.id, async (tx) => ({
      gifts: await tx.rows(`select w.*, p.name as person, a.name as account, c.name as campaign, r.id as response_id, r.flag from reward w join person p on p.id=w.person_id join account a on a.id=w.account_id join campaign c on c.id=w.campaign_id join response r on r.invitation_id=w.invitation_id order by w.updated_at desc limit 1000`),
      budgets: ['administrator', 'campaign_owner'].includes(req.user.role) || req.user.can_approve_gifts ? await tx.rows(`select c.name, (c.gift->>'budgetCents')::bigint as budget, c.gift->>'currency' as currency, coalesce(sum(w.amount_cents) filter (where w.status<>'declined'),0) as used from campaign c left join reward w on w.campaign_id=c.id where c.gift is not null group by c.id`) : [],
    })));
    app.post('/api/gifts/:id/retry', async (req) => {
      if (!req.user.can_approve_gifts) throw new UserError('You do not have the gift approval permission.', 403);
      return asStaff(req.user.id, async (tx) => {
        if (!(await tx.count(`update reward set status='accepted', attempts=attempts+1, updated_at=$2 where invitation_id=$1 and status='failed'`, [idOf(req), now()]))) throw new UserError('This gift did not fail.', 409);
        await addJob(tx, 'reward_order', { invitation: idOf(req) }); await record(tx, me(req), 'gift.retried', idOf(req)); return { ok: true };
      });
    });
    app.post('/api/gifts/:id/delivered', async (req) => {
      if (!req.user.can_approve_gifts) throw new UserError('You do not have the gift approval permission.', 403);
      return asStaff(req.user.id, async (tx) => {
        // A person saw that the gift arrived, or gave it in a different way.
        if (!(await tx.count(`update reward set status='delivered', updated_at=$2 where invitation_id=$1 and status in ('sent','failed')`, [idOf(req), now()]))) throw new UserError('Only a gift that was sent, or that failed, can be marked as delivered.', 409);
        await record(tx, me(req), 'gift.marked_delivered', idOf(req)); return { ok: true };
      });
    });
    app.get('/api/history', async (req) => { wide(req); return asStaff(req.user.id, (tx) => tx.rows(`select h.id, h.at, h.actor_kind, u.name as actor, h.action, h.entity_id, h.detail from history h left join app_user u on u.id=h.actor_id order by h.id desc limit 5000`)); });

    // Settings
    app.get('/api/settings', async (req) => {
      admin(req);
      const names: SecretName[] = ['smtp_password', 'salesforce_client_id', 'salesforce_client_secret', 'slack_bot_token', 'claude_api_key', 'tremendous_api_key', 'oidc_client_secret'];
      const stored = await asSystem(async (tx) => (await tx.rows('select key from secret')).map((r) => r.key));
      return asStaff(req.user.id, async (tx) => ({ brand: await setting(tx, 'brand'), company: await setting(tx, 'company'), email: await setting(tx, 'email'), salesforce: await setting(tx, 'salesforce'), slack: await setting(tx, 'slack'), claude: await setting(tx, 'claude'), gifts: await setting(tx, 'gifts'), oidc: await setting(tx, 'oidc'),
        secrets: Object.fromEntries(names.map((n) => [n, stored.includes(n)])), publicUrl: config.publicUrl, demo: isDemo }));
    });
    app.put('/api/settings/:key', async (req) => {
      admin(req);
      const { key } = z.object({ key: z.enum(['brand', 'company', 'email', 'salesforce', 'slack', 'claude', 'gifts', 'oidc']) }).parse(req.params);
      // Accept only the fields that exist, with the same type as the default.
      const shape = Object.fromEntries(Object.entries(DEFAULTS[key]).map(([k, v]) => [k, (Array.isArray(v) ? z.array(z.string().trim().min(1).max(200)).max(200) : v === null ? z.string().max(300_000).nullable() : typeof v === 'object' ? z.record(z.string(), z.string().max(100)) : typeof v === 'number' ? z.number() : typeof v === 'boolean' ? z.boolean() : z.string().trim().max(500)).optional()]));
      const b = z.strictObject(shape).parse(req.body) as any;
      if (key === 'brand') {
        const next = { ...DEFAULTS.brand, ...b }, bad = brandProblems({ primary: next.primary, onPrimary: next.onPrimary, background: next.background, text: next.text });
        if (bad.length) throw new UserError(bad.join(' '));
        if (b.logo && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(b.logo)) throw new UserError('The logo must be a PNG, JPEG or WebP picture.');
      }
      if (b.timezone && !validZone(b.timezone)) throw new UserError('This time zone is not known.');
      if (b.minimumReplies !== undefined && b.minimumReplies < 5) throw new UserError('The minimum number of replies cannot be below 5.');
      if (b.privacyUrl && !/^https:\/\//.test(b.privacyUrl)) throw new UserError('The privacy notice address must start with https://');
      if (key === 'company' && b.testMode === false) {
        const e = await asStaff(req.user.id, (tx) => setting(tx, 'email'));
        if (!isDemo && e.provider === 'none') throw new UserError('Connect an email provider before you turn test mode off.');
      }
      return asStaff(req.user.id, async (tx) => { const v = await saveSetting(tx, key, b); await record(tx, me(req), 'setting.changed', key, key === 'company' && b.testMode !== undefined ? { test_mode: b.testMode } : {}); return v; });
    });
    app.put('/api/secrets/:key', async (req) => {
      admin(req);
      if (isDemo) throw new UserError('The demo does not store keys.', 403);
      const { key } = z.object({ key: z.enum(['smtp_password', 'salesforce_client_id', 'salesforce_client_secret', 'slack_bot_token', 'claude_api_key', 'tremendous_api_key', 'oidc_client_secret']) }).parse(req.params);
      const { value } = z.object({ value: z.string().trim().min(1).max(4000) }).parse(req.body);
      await asSystem((tx) => saveSecret(tx, key, value)); await asStaff(req.user.id, (tx) => record(tx, me(req), 'secret.changed', key)); return { ok: true };
    });
    app.post('/api/connections/:name/test', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
      admin(req);
      const { name } = z.object({ name: z.string() }).parse(req.params);
      if (isDemo) throw new UserError('The demo has no outside connections.', 403);
      const check = CHECKS[name]; if (!check) throw new UserError('No such connection.', 404);
      try { return { ok: true, lines: await check(req.user) }; } catch (e: any) { return { ok: false, lines: [String(e.message).slice(0, 300)] }; }
    });
    const UserS = z.object({ email: z.string().trim().toLowerCase().regex(EMAIL), name: z.string().trim().min(1).max(100), role: z.enum(['administrator', 'campaign_owner', 'manager', 'account_lead']), managerId: z.uuid().nullable(), delegateId: z.uuid().nullable(), quotes: z.boolean(), gifts: z.boolean(), active: z.boolean() });
    app.get('/api/staff', async (req) => { admin(req); return asStaff(req.user.id, (tx) => tx.rows('select id, email, name, role, manager_id, delegate_id, can_approve_quotes, can_approve_gifts, active from app_user order by name')); });
    app.post('/api/staff', async (req) => { admin(req); const b = UserS.parse(req.body); return asStaff(req.user.id, async (tx) => { const r = await tx.one('insert into app_user(email,name,role,manager_id,delegate_id,can_approve_quotes,can_approve_gifts,active) values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (email) do nothing returning id', [b.email, b.name, b.role, b.managerId, b.delegateId, b.quotes, b.gifts, b.active]); if (!r) throw new UserError('This address is already in the list.', 409); await record(tx, me(req), 'staff.added', r.id, { role: b.role }); return r; }); });
    app.put('/api/staff/:id', async (req) => {
      admin(req); const b = UserS.parse(req.body), id = idOf(req);
      if (id === req.user.id && (!b.active || b.role !== 'administrator')) throw new UserError('You cannot remove your own administrator access.');
      await asStaff(req.user.id, async (tx) => { await tx.rows('update app_user set email=$2,name=$3,role=$4,manager_id=$5,delegate_id=$6,can_approve_quotes=$7,can_approve_gifts=$8,active=$9 where id=$1', [id, b.email, b.name, b.role, b.managerId, b.delegateId, b.quotes, b.gifts, b.active]); await record(tx, me(req), 'staff.changed', id, { role: b.role, active: b.active }); });
      if (!b.active) await asSystem((tx) => tx.rows('delete from session where user_id=$1', [id]));
      return { ok: true };
    });

    // Demo tools, and the test inbox before an email provider is connected
    app.get('/api/outbox', async (req) => { wide(req); return asStaff(req.user.id, (tx) => tx.rows('select id, recipient, subject, created_at, send_id is not null as survey from captured_mail order by id desc limit 300')); });
    app.get('/api/outbox/:id', async (req) => { wide(req); return asStaff(req.user.id, async (tx) => found(await tx.one('select id, recipient, subject, html, headers from captured_mail where id=$1', [Number((req.params as any).id)]))); });
    app.post('/api/demo/clock', { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } }, async (req) => {
      if (!isDemo) throw new UserError('Not found.', 404); wide(req);
      const { days } = z.object({ days: z.number().int().min(1).max(7) }).parse(req.body);
      for (let d = 0; d < days; d++) { await moveClock(864e5); await tick(); }
      return { now: now() };
    });
    app.post('/api/demo/answers', { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req) => { if (!isDemo) throw new UserError('Not found.', 404); wide(req); const { answerSome } = await import('../demo/play.ts'); return { answered: await answerSome() }; });
    app.get('/api/health/detail', async (req) => { admin(req); return asSystem(async (tx) => ({ worker: health, jobs: await tx.one(`select count(*) filter (where done_at is null and failed_at is null) as waiting, count(*) filter (where failed_at is not null) as failed from job`), failed: await tx.rows('select id, kind, attempts, last_error, failed_at from job where failed_at is not null order by failed_at desc limit 20') })); });
  });
}
async function missing(tx: Tx) {
  return tx.rows(`select distinct on (r.account_id, r.campaign_id) r.* from (select r.account_id, r.campaign_id, a.name, a.external_id, c.name as campaign, r.reason, r.outcome, r.id from eligibility_result r join account a on a.id=r.account_id join campaign c on c.id=r.campaign_id where c.status in ('active','paused')) r order by r.account_id, r.campaign_id, r.id desc`)
    .then((x) => x.filter((r) => r.outcome === 'missing'));
}
