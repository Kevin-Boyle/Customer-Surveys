import type { Tx } from '../db.ts';
import { setting } from '../settings.ts';
import { average, recommendationScore } from '../../shared/stats.ts';
import { isBlank, say, SCALE, type SurveyDefinition } from '../../shared/survey.ts';

const COUNTED = ['sent', 'delivered', 'bounced', 'unknown'];

export async function campaignReport(tx: Tx, campaignId: string) {
  const { minimumReplies: min } = await setting(tx, 'company');
  const enrollments = await tx.rows(`select e.*, a.name as account, u.name as lead, (select d.reason from approval_decision d where d.enrollment_id=e.id and d.choice in ('hold','decline') order by d.id desc limit 1) as last_reason
    from enrollment e join account a on a.id=e.account_id left join app_user u on u.id=a.lead_id where e.campaign_id=$1 order by a.name`, [campaignId]);
  const invitations = await tx.rows(`select i.id, i.enrollment_id, i.audience, i.status, i.stop_reason, i.viewed_at, i.survey_version_id, e.cohort, p.name as person, p.title, r.id as response_id, r.status as response, r.started_at, r.submitted_at, r.flag,
      (select count(*) from send s where s.invitation_id=i.id and s.status = any($2)) as messages
    from invitation i join enrollment e on e.id=i.enrollment_id join person p on p.id=i.person_id left join response r on r.invitation_id=i.id where i.campaign_id=$1 order by p.name`, [campaignId, COUNTED]);
  const answers = await tx.rows(`select a.response_id, a.question_id, a.value from answer a join response r on r.id=a.response_id join invitation i on i.id=r.invitation_id where i.campaign_id=$1 and a.on_path`, [campaignId]);
  const alerts = await tx.rows(`select al.id, al.response_id, al.status, al.outcome, al.category, al.due_at from alert al join response r on r.id=al.response_id join invitation i on i.id=r.invitation_id where i.campaign_id=$1`, [campaignId]);
  const readings = await tx.rows(`select cr.*, a.value as text, i.audience, p.name as person, ac.name as account, ac.id as account_id from comment_reading cr join answer a on a.response_id=cr.response_id and a.question_id=cr.question_id
    join response r on r.id=cr.response_id join invitation i on i.id=r.invitation_id join person p on p.id=i.person_id join account ac on ac.id=i.account_id where i.campaign_id=$1 and a.on_path`, [campaignId]);
  const versions = new Map<string, SurveyDefinition>((await tx.rows('select id, definition from survey_version where id in (select survey_version_id from invitation where campaign_id=$1)', [campaignId])).map((v) => [v.id, v.definition]));

  const byResponse = new Map<string, Map<string, any>>();
  for (const a of answers) (byResponse.get(a.response_id) ?? byResponse.set(a.response_id, new Map()).get(a.response_id)!).set(a.question_id, a.value);
  const scoreOf = (i: any) => {
    const def = versions.get(i.survey_version_id), q = def?.questions.find((x) => x.type === 'nps');
    const v = q && i.response_id && byResponse.get(i.response_id)?.get(q.id);
    return typeof v === 'number' ? v : null;
  };
  const invited = invitations.filter((i) => i.messages > 0);
  const started = invited.filter((i) => i.started_at), finished = invited.filter((i) => i.submitted_at);
  const latest = await tx.rows(`select distinct on (account_id) outcome from eligibility_result where campaign_id=$1 order by account_id, id desc`, [campaignId]);

  const accounts = enrollments.map((e) => ({
    enrollmentId: e.id, accountId: e.account_id, account: e.account, lead: e.lead, cohort: e.cohort, status: e.status, reason: e.last_reason ?? e.cancel_reason,
    people: invitations.filter((i) => i.enrollment_id === e.id).map((i) => ({
      invitationId: i.id, name: i.person, title: i.title, audience: i.audience, score: scoreOf(i), responseId: i.response_id, flag: i.flag,
      state: i.submitted_at ? 'finished' : i.started_at ? 'partial' : i.viewed_at ? 'viewed' : i.messages > 0 ? 'invited' : 'waiting', stopped: i.stop_reason, messages: i.messages,
      alerts: alerts.filter((a) => a.response_id && a.response_id === i.response_id).map((a) => ({ id: a.id, status: a.status, outcome: a.outcome, category: a.category })),
    })),
  }));

  const group = (list: any[]) => ({
    leader: recommendationScore(list.filter((i) => i.audience === 'leader').map(scoreOf).filter((x): x is number => x !== null), min),
    user: recommendationScore(list.filter((i) => i.audience === 'user').map(scoreOf).filter((x): x is number => x !== null), min),
  });
  const cohorts = [...new Set(enrollments.map((e) => e.cohort))].sort().map((c) => {
    const es = enrollments.filter((e) => e.cohort === c), is = invited.filter((i) => i.cohort === c);
    return { cohort: c, accounts: es.length, held: es.filter((e) => e.status === 'held').length, declined: es.filter((e) => e.status === 'declined').length, invited: is.length, finished: is.filter((i) => i.submitted_at).length, scores: group(is) };
  });

  const questions = [...versions].map(([vid, def]) => {
    const is = invited.filter((i) => i.survey_version_id === vid);
    return {
      versionId: vid, title: say(def.title), audience: is[0]?.audience ?? null, replies: is.filter((i) => i.response_id && byResponse.has(i.response_id)).length, partial: is.filter((i) => i.started_at && !i.submitted_at).length,
      questions: def.questions.map((q) => {
        const values = is.map((i) => (i.response_id ? byResponse.get(i.response_id)?.get(q.id) : undefined)).filter((v) => !isBlank(v));
        const base = { id: q.id, type: q.type, text: say(q.text), n: values.length };
        if (q.type === 'nps') return { ...base, score: recommendationScore(values, min), counts: spread(values, 0, 10) };
        if (SCALE[q.type]) return { ...base, average: average(values, min), counts: spread(values, ...SCALE[q.type]!) };
        if (q.options) return { ...base, choices: q.options.map((o) => ({ text: say(o.text), n: values.filter((v) => v === o.id || (Array.isArray(v) && v.includes(o.id))).length })) };
        return base;
      }),
    };
  });
  const themes = new Map<string, any[]>();
  for (const r of readings) for (const t of r.themes) (themes.get(t) ?? themes.set(t, []).get(t)!).push({ responseId: r.response_id, account: r.account, accountId: r.account_id, person: r.person, audience: r.audience, text: r.text, sentiment: r.sentiment });

  const leads = await tx.rows(`select u.name as lead, count(distinct e.id) as accounts,
      count(distinct e.id) filter (where e.status='held') as held_now, count(d.id) filter (where d.choice='hold') as holds, count(d.id) filter (where d.choice='hold' and d.reason='poor_relationship') as poor_relationship_holds,
      count(d.id) filter (where d.choice='decline') as declines, count(d.id) filter (where d.choice='remove_contact') as removals, count(distinct e.id) filter (where e.escalation > 0) as no_reply
    from enrollment e join account a on a.id=e.account_id left join app_user u on u.id=a.lead_id left join approval_decision d on d.enrollment_id=e.id where e.campaign_id=$1 group by u.name order by u.name`, [campaignId]);
  const campaign = await tx.one('select leader_version_id, user_version_id from campaign where id=$1', [campaignId]);
  return {
    audiences: [...(campaign?.leader_version_id ? ['leader'] : []), ...(campaign?.user_version_id ? ['user'] : [])],
    minimumReplies: min,
    coverage: {
      eligible: enrollments.length, missingData: latest.filter((l) => l.outcome === 'missing').length,
      awaiting: enrollments.filter((e) => e.status === 'awaiting').length, approved: enrollments.filter((e) => ['approved', 'launched'].includes(e.status)).length,
      held: enrollments.filter((e) => e.status === 'held').length, declined: enrollments.filter((e) => e.status === 'declined').length, cancelled: enrollments.filter((e) => e.status === 'cancelled').length,
      invited: invited.length, viewed: invited.filter((i) => i.viewed_at || i.started_at).length, started: started.length, finished: finished.length,
    },
    accounts, scores: group(invited), cohorts, questions,
    themes: [...themes].map(([theme, comments]) => ({ theme, comments })).sort((a, b) => b.comments.length - a.comments.length),
    unread: readings.filter((r) => r.status !== 'read').length, reader: readings.find((r) => r.reader)?.reader ?? null, leads,
  };
}
const spread = (values: number[], lo: number, hi: number) => Array.from({ length: hi - lo + 1 }, (_, k) => ({ value: lo + k, n: values.filter((v) => v === lo + k).length }));

/** A spreadsheet program can run a cell that starts with one of these characters. A quote mark in front stops it. */
export function csvCell(v: unknown) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export async function reportCsv(tx: Tx, campaignId: string) {
  const r = await campaignReport(tx, campaignId);
  const comments = await tx.rows(`select a.response_id, string_agg(a.value #>> '{}', E'\\n\\n' order by a.question_id) as text from answer a join response r on r.id=a.response_id join invitation i on i.id=r.invitation_id
    join comment_reading cr on cr.response_id=a.response_id and cr.question_id=a.question_id where i.campaign_id=$1 and a.on_path group by 1`, [campaignId]);
  const text = new Map(comments.map((c) => [c.response_id, c.text]));
  const rows: unknown[][] = [['Account', 'Account lead', 'Quarter', 'Account status', 'Reason', 'Person', 'Title', 'Group', 'Survey status', 'Recommendation score', 'Comments', 'Alert', 'Alert outcome']];
  for (const a of r.accounts) {
    if (!a.people.length) rows.push([a.account, a.lead, a.cohort, a.status, a.reason]);
    for (const p of a.people) rows.push([a.account, a.lead, a.cohort, a.status, a.reason, p.name, p.title, p.audience, p.state, p.score, text.get(p.responseId) ?? '', p.alerts.map((x) => x.status).join(' '), p.alerts.map((x) => x.outcome ?? '').join(' ')]);
  }
  return '\ufeff' + rows.map((x) => x.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
