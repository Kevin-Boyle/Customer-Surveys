import { useState } from 'react';
import { useParams } from 'react-router';
import { api } from '../../api.ts';
import { Area, day, Dialog, ErrorLine, Loading, Page, Select, Tag, Text, useAction, useData, useMe, word } from '../ui.tsx';

export function Approval() {
  const { id } = useParams(), { data: e, error, reload } = useData(`/api/approvals/${id}`), { reload: reloadMe } = useMe();
  const act = useAction(), [form, setForm] = useState<any>({}), [open, setOpen] = useState<'hold' | 'decline' | 'add' | null>(null), [removing, setRemoving] = useState<any>(null);
  const set = (x: any) => setForm({ ...form, ...x });
  const go = async (path: string, body: unknown) => { if (await act.run(() => api(`/api/approvals/${id}${path}`, { body }))) { setOpen(null); setRemoving(null); setForm({}); await reload(); reloadMe(); } };
  if (!e) return <Page title="Survey approval"><Loading error={error} /></Page>;
  const canDecide = ['awaiting', 'held'].includes(e.status), canAdd = !['declined', 'cancelled'].includes(e.status);
  const included = e.people.filter((p: any) => p.included), lacks = ['leader', 'user'].filter((a) => !included.some((p: any) => p.audience === a)), unmarked = included.some((p: any) => !p.audience);
  const reasons = (k: string) => e.reasons[k].map((r: string) => [r, word(r)] as [string, string]);
  const dialogError = <ErrorLine>{act.error}</ErrorLine>;
  return (
    <Page title={e.account} intro={<>{e.campaign}. <Tag k={e.status} />{e.hold_until && ` until ${day(e.hold_until)}`}</>}>
      <div className="panel small"><div className="row" style={{ justifyContent: 'flex-start', gap: '0.4rem 2rem' }}><span>Account lead: <strong>{e.lead ?? 'none'}</strong></span>{e.approver && e.approver !== e.lead && <span>Now with: <strong>{e.approver}</strong></span>}<span>Due: <strong>{day(e.due_on) || 'with everyone'}</strong></span><span>Product: <strong>{e.product ?? 'not set'}</strong></span>{e.status === 'awaiting' && <span>Decide by: <strong>{day(e.decide_by)}</strong></span>}</div></div>
      <section className="panel"><div className="row"><h2>Who gets the survey</h2>{canAdd && <button className="plain" onClick={() => setOpen('add')}>Add a person</button>}</div>
        <p className="muted">Mark each person. A leader decides about the contract, and a user works with the product. They get different surveys.</p>
        <ul className="plain-list">{e.people.map((p: any) => (
          <li key={p.id} className="row"><div><strong>{p.name ?? p.email}</strong>{p.title && `, ${p.title}`}<div className="small muted">{p.email}</div>{!p.included && <div className="small">Not included: {word(p.removed_reason ?? p.excluded_reason ?? 'neither')}</div>}{p.stop_reason && p.stop_reason !== 'finished' && <div className="small">Messages stopped: {word(p.stop_reason)}</div>}</div>
            {canDecide && !p.removed_reason && !p.excluded_reason ? <div className="buttons"><select aria-label={`Role of ${p.name ?? p.email}`} style={{ width: 'auto' }} value={p.audience ?? ''} onChange={(ev) => go(`/people/${p.id}/mark`, { audience: ev.target.value })}><option value="" disabled>Choose a role</option>{['leader', 'user', 'neither'].map((a) => <option key={a} value={a}>{word(a)}</option>)}</select><button className="plain" onClick={() => setRemoving(p)}>Remove</button></div> : p.audience && <Tag k={p.audience} />}</li>))}</ul></section>
      {canDecide && <section className="panel"><h2>Your decision</h2>
        {lacks.length > 0 && <Area label={`Why is no ${lacks.join(' and no ')} on the list?`} hint="Add a person above, or write the reason here. The reason shows in the report." rows={2} value={form.coverageNote ?? ''} onChange={(coverageNote) => set({ coverageNote })} />}
        <div className="buttons"><button disabled={act.busy || unmarked || !included.length} onClick={() => go('/decide', { choice: 'approve', coverageNote: form.coverageNote || null })}>Approve the survey</button><button className="plain" onClick={() => setOpen('hold')}>Hold until a date</button><button className="plain" onClick={() => setOpen('decline')}>Decline</button></div>
        {unmarked && <p className="small" style={{ marginTop: '0.75rem' }}>Choose a role for each person before you approve.</p>}
        <p className="small muted" style={{ marginTop: '0.75rem' }}>Holds, declines and removed people show next to your name in the campaign report.</p>{!open && !removing && dialogError}</section>}
      {e.status === 'approved' && <section className="panel"><h2>Tell the customer first</h2>{e.headsup_at ? <p>Recorded. The survey goes out at the next sending time.</p> : <>
        <p>A short personal note makes the survey expected. Change this draft and send it yourself, then record how you told them.</p><textarea aria-label="Draft note" rows={5} defaultValue={e.draft} />
        <div className="buttons" style={{ marginTop: '0.75rem' }}><span>I told them by</span>{['email', 'chat', 'text', 'call', 'meeting'].map((c) => <button key={c} className="plain" disabled={act.busy} onClick={() => go('/headsup', { channel: c })}>{word(c)}</button>)}</div>{dialogError}</>}</section>}
      {e.decisions.length > 0 && <section className="panel"><h2>What happened so far</h2><ul className="plain-list">{e.decisions.map((d: any, i: number) => <li key={i}>{day(d.decided_at)}: {word(d.choice)} by {d.by}{d.reason && `. Reason: ${word(d.reason)}`}{d.hold_until && `, until ${day(d.hold_until)}`}{d.note && <blockquote style={{ margin: '0.4rem 0 0' }}>{d.note}</blockquote>}</li>)}</ul></section>}

      <Dialog title={`Hold ${e.account}`} open={open === 'hold'} onClose={() => setOpen(null)}><p>The survey waits until the date you choose, and then you decide again. A hold can last {e.policy.maxHoldDays} days, and an account can be held {e.policy.maxHolds} times. It was held {e.hold_count} times so far.</p>
        <Select label="Reason" blank="Choose a reason" value={form.reason ?? ''} onChange={(reason) => set({ reason })} options={reasons('hold')} /><Text label="Hold until" type="date" value={form.until ?? ''} onChange={(until) => set({ until })} /><Area label="Note (optional)" rows={2} value={form.note ?? ''} onChange={(note) => set({ note })} />{dialogError}
        <div className="buttons"><button disabled={!form.reason || !form.until || act.busy} onClick={() => go('/decide', { choice: 'hold', reason: form.reason, until: form.until, note: form.note || null })}>Hold this account</button><button className="plain" onClick={() => setOpen(null)}>Cancel</button></div></Dialog>
      <Dialog title={`Decline ${e.account}`} open={open === 'decline'} onClose={() => setOpen(null)}><p>Declining takes this customer out of the campaign for good. A poor relationship is not on this list. Use a hold for that.</p>
        <Select label="Reason" blank="Choose a reason" value={form.reason ?? ''} onChange={(reason) => set({ reason })} options={reasons('decline')} /><Area label="Note (optional)" rows={2} value={form.note ?? ''} onChange={(note) => set({ note })} />{dialogError}
        <div className="buttons"><button className="danger" disabled={!form.reason || act.busy} onClick={() => go('/decide', { choice: 'decline', reason: form.reason, note: form.note || null })}>Decline this account</button><button className="plain" onClick={() => setOpen(null)}>Cancel</button></div></Dialog>
      <Dialog title={`Remove ${removing?.name ?? ''}`} open={!!removing} onClose={() => setRemoving(null)}><Select label="Reason" blank="Choose a reason" value={form.remove ?? ''} onChange={(remove) => set({ remove })} options={reasons('remove')} />{dialogError}<div className="buttons"><button disabled={!form.remove || act.busy} onClick={() => go(`/people/${removing.id}/remove`, { reason: form.remove })}>Remove this person</button><button className="plain" onClick={() => setRemoving(null)}>Cancel</button></div></Dialog>
      <Dialog title="Add a person" open={open === 'add'} onClose={() => setOpen(null)}><Text label="Name" value={form.name ?? ''} onChange={(name) => set({ name })} /><Text label="Work email" type="email" value={form.email ?? ''} onChange={(email) => set({ email })} /><Text label="Job title (optional)" value={form.title ?? ''} onChange={(title) => set({ title })} /><Select label="Role" blank="Choose a role" value={form.audience ?? ''} onChange={(audience) => set({ audience })} options={[['leader', 'Leader'], ['user', 'User']]} />{dialogError}<div className="buttons"><button disabled={!form.name || !form.email || !form.audience || act.busy} onClick={() => go('/people', { name: form.name, email: form.email, title: form.title || undefined, audience: form.audience })}>Add this person</button><button className="plain" onClick={() => setOpen(null)}>Cancel</button></div></Dialog>
    </Page>
  );
}
