import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../../api.ts';
import { Area, day, Dialog, ErrorLine, Export, Loading, Page, Select, Table, Tabs, Tag, Text, time, useAction, useData, useMe, word } from '../ui.tsx';

export function Alerts() {
  const { data, error } = useData('/api/alerts'), [tab, setTab] = useState('open');
  if (!data) return <Page title="Alerts"><Loading error={error} /></Page>;
  const list = data.filter((a: any) => a.status === tab);
  return <Page title="Alerts" intro="A low score or a worrying comment opens an alert. The tool never answers the customer by itself."><Tabs value={tab} onChange={setTab} tabs={[['open', `Open (${data.filter((a: any) => a.status === 'open').length})`], ['closed', `Closed (${data.filter((a: any) => a.status === 'closed').length})`]]} /><Table label="Alerts" empty="No alerts here." head={['Customer', 'Person', 'Why', 'Owner', tab === 'open' ? 'Due' : 'Outcome']} rows={list.map((a: any) => [<Link to={`/alerts/${a.id}`}>{a.account}</Link>, a.person, <Tag k={a.category} />, a.owner, a.status === 'open' ? <>{time(a.due_at)}{a.escalated_at && <div className="small error">Overdue</div>}</> : word(a.outcome)])} /></Page>;
}
export function Alert() {
  const { id } = useParams(), { reload: reloadMe } = useMe(), { data: a, error, reload } = useData(`/api/alerts/${id}`), act = useAction(), [f, setF] = useState({ outcome: '', note: '' });
  if (!a) return <Page title="Alert"><Loading error={error} /></Page>;
  return <Page title={a.account} intro={<><Tag k={a.category} /> <Tag k={a.status} /></>}>
    <section className="panel"><h2>What the customer said</h2><p>{a.kind === 'low_score' ? `${a.person} gave a score of ${a.quoted}.` : `${a.person} wrote:`}</p>{a.kind === 'comment' && <blockquote>{a.quoted ?? 'Open the full reply to read the comment.'}</blockquote>}<p><Link to={`/responses/${a.response_id}`}>Read the full reply</Link></p><p className="small muted">{word(a.audience)}{a.title && `, ${a.title}`}. Owner: {a.owner ?? 'none'}. Due {time(a.due_at)}.</p></section>
    {a.status === 'open' ? <form className="panel" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await api(`/api/alerts/${id}/close`, { body: { outcome: f.outcome, note: f.note } }); await reload(); reloadMe(); }); }}><h2>Close this alert</h2><p>Talk to the customer first, then record what happened.</p><Select label="Outcome" blank="Choose an outcome" value={f.outcome} onChange={(outcome) => setF({ ...f, outcome })} options={['resolved', 'plan_agreed', 'no_action_needed', 'customer_leaving', 'false_alarm'].map((o) => [o, word(o)])} /><Area label="What you did (optional)" value={f.note} onChange={(note) => setF({ ...f, note })} /><ErrorLine>{act.error}</ErrorLine><button disabled={!f.outcome || act.busy}>Close the alert</button></form>
      : <section className="panel"><h2>Outcome</h2><p>{word(a.outcome)}, {day(a.closed_at)}.</p>{a.outcome_note && <blockquote>{a.outcome_note}</blockquote>}</section>}</Page>;
}
function Marked({ text, part }: { text: string; part: string | null }) { const i = part ? text.indexOf(part) : -1; return i < 0 ? <>{text}</> : <>{text.slice(0, i)}<mark>{part}</mark>{text.slice(i + part!.length)}</>; }

export function ResponsePage() {
  const { id } = useParams(), { data: r, error, reload } = useData(`/api/responses/${id}`), act = useAction(), [body, setBody] = useState('');
  if (!r) return <Page title="Reply"><Loading error={error} /></Page>;
  return <Page title={r.person} intro={<><Link to={`/customers/${r.account_id}`}>{r.account}</Link>{r.title && `, ${r.title}`}. {word(r.audience)} survey, {r.campaign}. <Tag k={r.status} /> {day(r.submitted_at ?? r.started_at)}</>}>
    {r.flag && <section className="panel"><h2>{word(r.flag)}</h2><p>{r.flag_cleared_by ? 'A person looked at this reply and accepted it.' : 'The answers still count. A gift for this reply waits until a person looks at it.'}</p>{!r.flag_cleared_by && <button className="plain" onClick={() => act.run(async () => { await api(`/api/responses/${id}/clear-flag`, { body: {} }); await reload(); })}>This reply looks fine</button>}<ErrorLine>{act.error}</ErrorLine></section>}
    <section className="panel"><h2>Answers</h2>{r.answers.map((a: any) => <div key={a.id} style={{ borderTop: '1px solid var(--line)', padding: '0.9rem 0' }}><h3>{a.text}</h3>{a.type.endsWith('text') ? <blockquote><Marked text={a.value} part={a.reading?.evidence ?? null} /></blockquote> : <p>{String(a.value)}</p>}{!a.onPath && r.status === 'submitted' && <p className="small muted">The person went back and took another path. This answer is not in the results.</p>}{a.reading && <p className="small muted">{a.reading.status === 'read' ? <>Read by {a.reading.reader === 'word list' ? 'the demo word list' : a.reading.reader}: {word(a.reading.sentiment).toLowerCase()}{a.reading.concern !== 'none' && `, ${word(a.reading.concern).toLowerCase()}`}{a.reading.themes?.length > 0 && `. Themes: ${a.reading.themes.join(', ')}`}.</> : a.reading.status === 'failed' ? 'The automatic reading failed. Read this comment yourself.' : 'Not read automatically yet.'}</p>}</div>)}</section>
    <section className="panel"><h2>Feedback that came by email or in a talk</h2>{r.feedback.map((f: any, i: number) => <div key={i}><blockquote>{f.body}</blockquote><p className="small muted">{f.by}, {day(f.logged_at)}</p></div>)}<Area label="Add feedback" rows={3} value={body} onChange={setBody} /><ErrorLine>{act.error}</ErrorLine><button className="plain" disabled={!body.trim() || act.busy} onClick={() => act.run(async () => { await api(`/api/invitations/${r.invitation_id}/feedback`, { body: { body } }); setBody(''); await reload(); })}>Save</button></section></Page>;
}

export function Quotes() {
  const { me } = useMe(), { data, error, reload } = useData('/api/quotes'), act = useAction(), [tab, setTab] = useState('usable'), [dlg, setDlg] = useState<any>(null), [text, setText] = useState('');
  if (!data) return <Page title="Quotes"><Loading error={error} /></Page>;
  const open = (q: any, kind: string) => { setText(''); act.setError(''); setDlg({ q, kind }); };
  const usable = data.filter((q: any) => q.usable), blocked = data.filter((q: any) => !q.usable && q.text !== null), no = data.filter((q: any) => q.text === null);
  const list = { usable, blocked, no }[tab]!;
  const pending = (q: any) => q.exceptions.find((x: any) => !x.approved && !x.refused);
  return <Page title="Quotes" intro="A quote can be used only when the person said yes and the contract allows it."><Tabs value={tab} onChange={setTab} tabs={[['usable', `Can be used (${usable.length})`], ['blocked', `Blocked (${blocked.length})`], ['no', `No permission (${no.length})`]]} />
    {!list.length && <p className="empty">No quotes here.</p>}
    {list.map((q: any) => <section className="panel" key={q.id}>{q.text !== null ? <><blockquote>{q.text}</blockquote><p><strong>Credit as:</strong> {q.credit}</p></> : <p>The words are hidden because the person did not agree to be quoted.</p>}<p className="small">{q.reason} <Link to={`/customers/${q.accountId}`}>{q.account}</Link></p>
      {q.uses.length > 0 && <p className="small">{q.usable ? 'Used in' : 'Take it out of'}: {q.uses.map((u: any) => u.usedIn).join(', ')}</p>}
      <div className="buttons">{q.usable && <button className="plain" onClick={() => open(q, 'use')}>Record a use</button>}{!q.usable && q.text !== null && q.publicity !== 'prohibited' && !pending(q) && <button className="plain" onClick={() => open(q, 'ask')}>Ask for an exception</button>}{pending(q) && (me.user.can_approve_quotes && pending(q).requestedBy !== me.user.id ? <button onClick={() => open(q, 'answer')}>Answer the request</button> : <span className="muted">An exception request waits for an approver.</span>)}</div></section>)}
    <Dialog title={{ use: 'Record where you used it', ask: 'Ask for an exception', answer: 'Answer the request' }[dlg?.kind as string] ?? ''} open={!!dlg} onClose={() => setDlg(null)}>{dlg?.kind === 'use' && <Text label="Where" hint="For example, the pricing page." value={text} onChange={setText} />}{dlg?.kind === 'ask' && <Area label="Why, and what approval do you have in writing?" value={text} onChange={setText} />}{dlg?.kind === 'answer' && <><blockquote>{pending(dlg.q)?.reason}</blockquote><Text label="Allow it until" type="date" value={text} onChange={setText} /></>}<ErrorLine>{act.error}</ErrorLine>
      <div className="buttons">{dlg?.kind === 'answer' ? <><button disabled={!text || act.busy} onClick={() => act.run(async () => { await api(`/api/quote-exceptions/${pending(dlg.q).id}`, { body: { approve: true, expires: text } }); setDlg(null); await reload(); })}>Approve</button><button className="plain" onClick={() => act.run(async () => { await api(`/api/quote-exceptions/${pending(dlg.q).id}`, { body: { approve: false } }); setDlg(null); await reload(); })}>Refuse</button></> : <button disabled={!text.trim() || act.busy} onClick={() => act.run(async () => { await api(`/api/quotes/${dlg.q.id}/${dlg.kind === 'use' ? 'use' : 'exception'}`, { body: dlg.kind === 'use' ? { usedIn: text } : { reason: text } }); setDlg(null); await reload(); })}>Save</button>}<button className="plain" onClick={() => setDlg(null)}>Cancel</button></div></Dialog></Page>;
}

const GIFT_NOTE: Record<string, string> = {
  offered: 'The person saw the offer and did not choose yet. Nothing to do.',
  review: 'The reply has a flag. A person must look at the reply before the gift goes out.',
  accepted: 'The person chose. The tool orders the gift at its next run.',
  sent: 'The gift provider has the order. The tool asks the provider if it arrived.',
  delivered: 'The gift arrived.',
  failed: 'The gift provider refused the order.',
  declined: 'The person did not want a gift.',
};
export function Gifts() {
  const { me } = useMe(), { data, error, reload } = useData('/api/gifts'), act = useAction(), [show, setShow] = useState('');
  if (!data) return <Page title="Gifts"><Loading error={error} /></Page>;
  const money = (c: number, cur: string) => new Intl.NumberFormat('en', { style: 'currency', currency: cur }).format(c / 100);
  const can = me.user.can_approve_gifts, post = (g: any, what: string) => act.run(async () => { await api(`/api/gifts/${g.invitation_id}/${what}`, { body: {} }); await reload(); });
  const count = (k: string) => data.gifts.filter((g: any) => g.status === k).length, list = data.gifts.filter((g: any) => !show || g.status === show);
  const waiting = count('review') + count('failed');
  return <Page title="Gifts" intro="Each person can get one gift for each invitation. The offer does not depend on their score." actions={<Export name="gifts.csv" head={['Person', 'Customer', 'Campaign', 'Choice', 'Amount', 'Currency', 'Status', 'Changed']} rows={() => list.map((g: any) => [g.person, g.account, g.campaign, word(g.choice), g.amount_cents / 100, g.currency, word(g.status), g.updated_at])} />}>
    {data.budgets.map((b: any) => <p key={b.name}>{b.name}: {money(b.used, b.currency)} of {money(b.budget, b.currency)} is offered or spent.</p>)}
    <p>{waiting ? `${waiting} ${waiting === 1 ? 'gift waits' : 'gifts wait'} for a person: ${count('review')} for a look at the reply, ${count('failed')} after a refused order.` : 'No gift waits for a person.'} {count('offered')} wait for the customer to choose, and {count('accepted') + count('sent')} are on their way.</p>
    <ErrorLine>{act.error}</ErrorLine>
    <Select label="Show" blank={`All gifts (${data.gifts.length})`} value={show} onChange={setShow} options={Object.keys(GIFT_NOTE).filter(count).map((k) => [k, `${word(k)} (${count(k)})`] as [string, string])} />
    <Table label="Gifts" empty="No gifts yet." head={['Person', 'Customer', 'Choice', 'Amount', 'Status', 'What happens next', '']} rows={list.map((g: any) => [g.person, g.account, word(g.choice) || 'No answer yet', money(g.amount_cents, g.currency), <><Tag k={g.status} />{g.detail && <div className="small muted">{g.detail}</div>}</>, <span className="small">{GIFT_NOTE[g.status]}</span>,
      <span className="buttons">{g.status === 'review' && <Link to={`/responses/${g.response_id}`}>Look at the reply</Link>}{g.status === 'failed' && can && <button className="link" disabled={act.busy} onClick={() => post(g, 'retry')}>Try again</button>}{['sent', 'failed'].includes(g.status) && can && <button className="link" disabled={act.busy} onClick={() => post(g, 'delivered')}>Mark as delivered</button>}</span>])} /></Page>;
}
