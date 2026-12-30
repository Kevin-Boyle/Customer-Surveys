import type { Tx } from '../db.ts';
import { now } from '../clock.ts';
import { dayIn } from '../../shared/dates.ts';
import { record } from '../history.ts';
import { UserError } from './campaigns.ts';

export type QuoteState = { usable: boolean; reason: string };
/** A quote needs a yes from the person and a yes from the contract. Anything else blocks it. */
export function quoteState(q: { use_words: boolean; withdrawn_at: unknown; publicity: string | null; exception_until: string | null }, today: string): QuoteState {
  if (q.withdrawn_at || !q.use_words) return { usable: false, reason: q.withdrawn_at && q.use_words ? 'The person withdrew permission.' : 'The person did not give permission.' };
  if (q.publicity === 'allowed') return { usable: true, reason: 'The person and the contract allow it.' };
  if (q.publicity === 'prohibited') return { usable: false, reason: 'The contract prohibits publicity.' };
  if (q.exception_until && q.exception_until >= today) return { usable: true, reason: `An approved exception allows it until ${q.exception_until}.` };
  return q.publicity === 'needs_approval' ? { usable: false, reason: 'The contract needs written approval first.' } : { usable: false, reason: 'Nobody has checked what the contract says.' };
}

export async function listQuotes(tx: Tx, id?: string) {
  const rows = await tx.rows(`select q.*, a.value as text, ac.name as account_name, p.name as person_name, p.title, i.audience, c.name as campaign, coalesce(ap.publicity,'unknown') as publicity,
      (select max(x.expires_on)::text from quote_exception x where x.permission_id=q.id and x.approved_at is not null and not x.refused) as exception_until,
      (select json_agg(json_build_object('id',x.id,'reason',x.reason,'requestedBy',x.requested_by,'approved',x.approved_at is not null and not x.refused,'refused',x.refused,'expires',x.expires_on) order by x.requested_at) from quote_exception x where x.permission_id=q.id) as exceptions,
      (select json_agg(json_build_object('usedIn',u.used_in,'at',u.used_at) order by u.used_at) from quote_use u where u.permission_id=q.id) as uses
    from quote_permission q join response r on r.id=q.response_id join invitation i on i.id=r.invitation_id join campaign c on c.id=i.campaign_id join person p on p.id=i.person_id
    join account ac on ac.id=q.account_id left join account_policy ap on ap.account_id=q.account_id join answer a on a.response_id=q.response_id and a.question_id=q.question_id
    where ($1::uuid is null or q.id=$1) order by q.decided_at desc`, [id ?? null]);
  const today = dayIn(now(), 'UTC');
  return rows.map((q) => {
    const state = quoteState(q, today);
    return {
      id: q.id, accountId: q.account_id, account: q.account_name, campaign: q.campaign, audience: q.audience, publicity: q.publicity, ...state,
      // Text that nobody may use stays hidden here. The response page still shows the answer.
      text: q.use_words ? q.text : null, withdrawn: !!q.withdrawn_at,
      credit: [q.use_name && q.person_name, q.use_title && q.title, q.use_company && q.account_name].filter(Boolean).join(', ') || 'A customer',
      exceptions: q.exceptions ?? [], uses: q.uses ?? [],
    };
  });
}
export async function recordUse(tx: Tx, userId: string, id: string, usedIn: string) {
  const [q] = await listQuotes(tx, id);
  if (!q) throw new UserError('No such quote.', 404);
  if (!q.usable) throw new UserError(`This quote cannot be used. ${q.reason}`, 409);
  await tx.rows('insert into quote_use(permission_id,account_id,used_in,used_by,used_at) values ($1,$2,$3,$4,$5)', [id, q.accountId, usedIn, userId, now()]);
  await record(tx, { kind: 'staff', id: userId }, 'quote.used', id);
}
