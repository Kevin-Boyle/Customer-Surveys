import { asSystem } from '../db.ts';
import { now } from '../clock.ts';
import { addressHash } from '../crypto.ts';
import { record, SYSTEM, type Actor } from '../history.ts';
import { setting } from '../settings.ts';
import { UserError } from './campaigns.ts';

/** Gives everything the tool holds about one person. */
export async function exportPerson(personId: string) {
  return asSystem(async (tx) => {
    const person = await tx.one('select id, external_id, email, name, title, timezone, departed, source_opted_out, created_at from person where id=$1', [personId]);
    if (!person) throw new UserError('No such person.', 404);
    const q = (sql: string) => tx.rows(sql, [personId]);
    return {
      person,
      accounts: await q('select a.name, a.external_id, ap.role from account_person ap join account a on a.id=ap.account_id where ap.person_id=$1'),
      invitations: await q('select i.id, c.name as campaign, i.audience, i.status, i.stop_reason, i.created_at, i.viewed_at from invitation i join campaign c on c.id=i.campaign_id where i.person_id=$1'),
      messages: await q('select s.step, s.status, s.sent_at from send s join invitation i on i.id=s.invitation_id where i.person_id=$1'),
      answers: await q('select r.id as response, a.question_id, a.value, a.on_path, a.updated_at from answer a join response r on r.id=a.response_id join invitation i on i.id=r.invitation_id where i.person_id=$1'),
      readings: await q('select cr.question_id, cr.sentiment, cr.concern, cr.evidence, cr.themes, cr.reader from comment_reading cr join response r on r.id=cr.response_id join invitation i on i.id=r.invitation_id where i.person_id=$1'),
      alerts: await q('select al.kind, al.category, al.quoted, al.status, al.outcome, al.outcome_note from alert al join response r on r.id=al.response_id join invitation i on i.id=r.invitation_id where i.person_id=$1'),
      repliesByEmail: await q('select f.body, f.logged_at from reply_feedback f join invitation i on i.id=f.invitation_id where i.person_id=$1'),
      quotePermissions: await q('select q.* from quote_permission q join response r on r.id=q.response_id join invitation i on i.id=r.invitation_id where i.person_id=$1'),
      gifts: await q('select status, choice, amount_cents, currency, updated_at from reward where person_id=$1'),
      optOuts: person.email ? await tx.rows('select source, created_at from opt_out where email_hash=$1', [addressHash(person.email)]) : [],
    };
  });
}

/** Deletes one person and their answers. A hash of the address stays, so the tool never writes to them again. */
export async function deletePerson(personId: string, actor: Actor) {
  return asSystem(async (tx) => {
    const p = await tx.one('select id, email from person where id=$1 for update', [personId]);
    if (!p) throw new UserError('No such person.', 404);
    const uses = await tx.rows('select u.used_in from quote_use u join quote_permission q on q.id=u.permission_id join response r on r.id=q.response_id join invitation i on i.id=r.invitation_id where i.person_id=$1', [personId]);
    if (p.email) {
      await tx.rows(`insert into opt_out(email_hash,email,source,created_at) values ($1,null,'recipient',$2) on conflict do nothing`, [addressHash(p.email), now()]);
      await tx.rows('update opt_out set email=null where email_hash=$1', [addressHash(p.email)]);
      await tx.rows('delete from captured_mail where lower(recipient)=lower($1)', [p.email]);
    }
    await tx.rows('delete from job where payload->>\'invitation\' in (select id::text from invitation where person_id=$1) or payload->>\'response\' in (select r.id::text from response r join invitation i on i.id=r.invitation_id where i.person_id=$1)', [personId]);
    await tx.rows('delete from person where id=$1', [personId]);
    await record(tx, actor, 'person.deleted', personId, { quote_uses: uses.length });
    return { quoteWasUsedIn: uses.map((u) => u.used_in) };
  });
}

/** Deletes survey records that are older than the period the company set. */
export async function applyRetention() {
  await asSystem(async (tx) => {
    const { retentionMonths } = await setting(tx, 'company');
    if (!retentionMonths) return;
    const rows = await tx.rows(`delete from invitation where created_at < $1::timestamptz - make_interval(months => $2) returning id`, [now(), retentionMonths]);
    if (rows.length) await record(tx, SYSTEM, 'retention.applied', null, { invitations: rows.length });
    await tx.rows(`delete from captured_mail where created_at < now() - interval '30 days'`);
    await tx.rows(`delete from job where done_at < now() - interval '30 days' and unique_key not like 'submitted:%'`);
    await tx.rows('delete from session where expires_at < now()');
  });
}
