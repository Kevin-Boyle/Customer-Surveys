import { asSystem } from '../db.ts';
import { now } from '../clock.ts';
import { sha256 } from '../crypto.ts';
import { pathFor, type Answers, type SurveyDefinition } from '../../shared/survey.ts';
import * as R from '../engine/respond.ts';
import { COMMENTS, seededRandom } from './data.ts';
import { runJobs, moveGifts } from '../engine/jobs.ts';

/** Lets some invented customers answer, so a visitor can see results without taking 80 surveys. */
export async function answerSome(share = 0.35) {
  const list = await asSystem((tx) => tx.rows(`select i.id, i.audience, v.definition, (select count(*) from send s where s.invitation_id=i.id and s.status in ('sent','delivered')) as n from invitation i join survey_version v on v.id=i.survey_version_id
    where i.status='active' and i.expires_at > $1 and exists (select 1 from send s where s.invitation_id=i.id and s.status in ('sent','delivered')) and not exists (select 1 from response r where r.invitation_id=i.id) order by i.id`, [now()]));
  let answered = 0;
  for (const i of list) {
    const rnd = seededRandom(parseInt(sha256(i.id + ':' + i.n).slice(0, 8), 16));
    if (rnd() > share) continue;
    const mood = rnd(), pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
    const score = mood < 0.2 ? Math.floor(rnd() * 5) : mood < 0.45 ? 6 + Math.floor(rnd() * 3) : 9 + Math.floor(rnd() * 2);
    const comment = pick(score <= 5 ? COMMENTS.bad : score <= 8 ? COMMENTS.mixed : COMMENTS.good);
    const def = i.definition as SurveyDefinition, answers: Answers = {};
    const opened: any = await R.open(i.id, undefined);
    if (!opened.key) continue;
    const partial = rnd() < 0.12;
    for (let guard = 0; guard < def.questions.length; guard++) {
      const q = pathFor(def, answers).map((id) => def.questions.find((x) => x.id === id)!).find((x) => !(x.id in answers));
      if (!q || (partial && guard === 2)) break;
      const scale = (lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(lo + ((hi - lo) * score) / 10 + rnd() - 0.5)));
      const v = q.type === 'nps' ? score : q.type === 'scale5' ? scale(1, 5) : q.type === 'scale10' ? scale(1, 10) : q.type === 'single' ? pick(score < 5 ? q.options! : q.options!.slice(0, 2)).id : q.type === 'multiple' ? [pick(q.options!).id] : q.id === 'why_not' ? 'I have not had time for the training yet.' : comment;
      answers[q.id] = v;
      await R.saveAnswer(i.id, opened.key, q.id, v);
    }
    // The invented person takes about three minutes, so the speed check does not flag the reply.
    await asSystem((tx) => tx.rows(`update response set opened_at=opened_at - interval '3 minutes' where invitation_id=$1`, [i.id]));
    if (!partial) {
      const after = await R.submit(i.id, opened.key);
      if (after.quotes[0] && score >= 9) await R.setQuote(i.id, opened.key, after.quotes[0].questionId, { words: true, name: rnd() < 0.7, title: rnd() < 0.6, company: rnd() < 0.5 });
      if (after.gift) await R.chooseGift(i.id, opened.key, pick(['accept', 'accept', 'donate', 'decline'] as const));
    }
    answered++;
  }
  await runJobs(1000); await moveGifts(); await runJobs(200);
  return answered;
}
