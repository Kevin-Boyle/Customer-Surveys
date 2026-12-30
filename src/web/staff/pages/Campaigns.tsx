import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { api } from '../../api.ts';
import { Area, Check, day, Dialog, ErrorLine, isWide, Loading, Page, Select, Table, Tabs, Tag, Text, time, useAction, useData, useMe, word } from '../ui.tsx';
import { AccountsReport, Report } from './Report.tsx';

const FIELD = { first_contract_start: 'first contract start', latest_contract_start: 'latest contract start' } as Record<string, string>;
export function ruleText(r: any) {
  const f = Object.entries(r.filters ?? {}).filter(([, v]: any) => v?.length).map(([k, v]: any) => `${k} is ${v.join(' or ')}`).join(', and ');
  return (r.type === 'everyone' ? 'Every customer' : `Customers who reach ${r.months} months after their ${FIELD[r.dateField]}`) + (f ? `, where ${f}` : '') + '.';
}

export function Campaigns() {
  const { me } = useMe(), { data, error } = useData('/api/campaigns');
  return <Page title="Campaigns" actions={isWide(me) && <Link className="button" to="/campaigns/new">New campaign</Link>}>{!data ? <Loading error={error} /> : <Table label="Campaigns" head={['Name', 'Status', 'Who gets it', 'Accounts', 'Waiting', 'Finished']} empty="No campaigns yet." rows={data.map((c: any) => [<Link to={`/campaigns/${c.id}`}>{c.name}</Link>, <Tag k={c.status} />, ruleText(c.rule), c.accounts, c.awaiting, c.finished])} />}</Page>;
}

export function Campaign() {
  const { id } = useParams(), { me } = useMe(), { data: c, error, reload } = useData(`/api/campaigns/${id}`), [q, setQ] = useSearchParams(), act = useAction();
  const wide = isWide(me), tab = q.get('tab') ?? (c?.status === 'draft' ? 'preview' : 'report');
  if (!c) return <Page title="Campaign"><Loading error={error} /></Page>;
  const status = (s: string) => act.run(async () => { await api(`/api/campaigns/${id}/status`, { body: { status: s } }); await reload(); setQ({}); });
  const tabs: [string, string][] = [['report', 'Report'], ['accounts', 'Accounts'], ['approvals', 'Approvals'], ['sends', 'Messages sent'], ...(wide ? [['preview', 'Who is due'] as [string, string]] : []), ['setup', 'Setup']];
  return (
    <Page title={c.name} intro={<><Tag k={c.status} /> {ruleText(c.rule)}</>} actions={wide && <>
      {c.status === 'draft' && <><Link className="button plain" to={`/campaigns/${id}/edit`}>Edit</Link><button disabled={act.busy} onClick={() => status('active')}>Start the campaign</button></>}
      {c.status === 'active' && <button className="plain" disabled={act.busy} onClick={() => status('paused')}>Pause</button>}
      {c.status === 'paused' && <><button disabled={act.busy} onClick={() => status('active')}>Continue</button><button className="plain" disabled={act.busy} onClick={() => status('closed')}>Close for good</button></>}</>}>
      <ErrorLine>{act.error}</ErrorLine>
      {c.status === 'draft' && <p>Starting the campaign asks for approval of each customer that is due. No customer gets an email before a person approves.</p>}
      <Tabs tabs={c.status === 'draft' ? tabs.slice(-2) : tabs} value={tab} onChange={(t) => setQ({ tab: t })} />
      {tab === 'report' && <Report id={id!} />}{tab === 'accounts' && <AccountsReport id={id!} />}{tab === 'approvals' && <Approvals c={c} />}{tab === 'sends' && <Sends id={id!} />}{tab === 'preview' && <Preview path={`/api/campaigns/${id}/eligibility`} />}
      {tab === 'setup' && <div className="two"><section className="panel"><h2>Rules</h2><ul><li>{c.approval_mode === 'per_account' ? `Each account lead decides within ${c.policy.approvalDays} days.` : 'The campaign owner approves the whole list.'}</li><li>A hold lasts at most {c.policy.maxHoldDays} days, {c.policy.maxHolds} times.</li><li>The first email waits {c.policy.headsupWaitDays} days for the personal note.</li><li>Nobody gets a survey within {c.policy.recontactDays} days of the last one.</li><li>Links work for {c.policy.linkDays} days.</li><li>An alert must be handled within {c.policy.alertHours} hours.</li><li>Emails leave from {c.policy.sendHour}:00 on weekdays in the recipient’s time zone.</li><li>{c.gift ? `Gift: ${c.gift.amountCents / 100} ${c.gift.currency}, total budget ${c.gift.budgetCents / 100}.` : 'No gift.'}</li></ul><p>Replies go to {c.reply_to}.</p>{wide && <Link to={`/campaigns/new?copy=${id}`}>Copy to a new campaign</Link>}</section>
        <section className="panel"><h2>Messages</h2>{c.messages.map((m: any) => <div key={m.position}><h3>Day {m.offset_days}: {m.subject}</h3><blockquote>{m.body}</blockquote></div>)}</section></div>}
    </Page>
  );
}

function Approvals({ c }: { c: any }) {
  const { me } = useMe(), { data, error, reload } = useData(`/api/campaigns/${c.id}/approvals`), act = useAction(), [note, setNote] = useState('');
  if (!data) return <Loading error={error} />;
  const waiting = data.filter((e: any) => e.status === 'awaiting').length;
  return <>{c.approval_mode === 'whole_list' && isWide(me) && waiting > 0 && <section className="panel"><h2>Approve the list</h2><p>This approves all {waiting} waiting accounts. People with no role are left out.</p><Text label="Note for the record (optional)" value={note} onChange={setNote} /><ErrorLine>{act.error}</ErrorLine><button disabled={act.busy} onClick={() => act.run(async () => { await api(`/api/campaigns/${c.id}/approve-list`, { body: { note } }); await reload(); })}>Approve {waiting} accounts</button></section>}
    <Table label="Approvals" head={['Account', 'Status', 'Account lead', 'Now with', 'Date', 'Customer was told']} rows={data.map((e: any) => [<Link to={`/approvals/${e.id}`}>{e.account}</Link>, <Tag k={e.status} />, e.lead, e.status === 'awaiting' ? e.approver : '', e.status === 'awaiting' ? `Decide by ${day(e.decide_by)}` : e.status === 'held' ? `Until ${day(e.hold_until)}` : day(e.approved_at), day(e.headsup_at)])} /></>;
}

function Sends({ id }: { id: string }) {
  const { me } = useMe(), { data, error, reload } = useData(`/api/campaigns/${id}/sends`), act = useAction();
  if (!data) return <Loading error={error} />;
  const unclear = data.filter((s: any) => ['unknown', 'failed'].includes(s.status));
  const settle = (s: any, answer: string) => act.run(async () => { await api(`/api/sends/${s.id}/resolve`, { body: { answer } }); await reload(); });
  return <>{unclear.length > 0 && <section className="panel"><h2>Needs a check</h2><p>The tool does not know if these messages arrived, or the provider refused them. It never sends them again by itself. Look in your email provider’s log, then choose.</p><ErrorLine>{act.error}</ErrorLine><ul className="plain-list">{unclear.map((s: any) => <li key={s.id} className="row"><div><strong>{s.person}</strong>, {s.account}. Message {s.step}. <Tag k={s.status} /><div className="small muted">{time(s.claimed_at)}. {word(s.detail)}</div></div>{isWide(me) && <div className="buttons">{s.status === 'unknown' && <button className="plain" disabled={act.busy} onClick={() => settle(s, 'was_sent')}>It was sent</button>}<button className="plain" disabled={act.busy} onClick={() => settle(s, 'send_again')}>Send it again</button></div>}</li>)}</ul></section>}
    <Table label="Messages" head={['Person', 'Account', 'Message', 'Status', 'When']} rows={data.map((s: any) => [s.person, s.account, s.step, <><Tag k={s.status} />{s.detail && s.status !== 'unknown' && <div className="small muted">{word(s.detail)}</div>}</>, s.sent_at ? time(s.sent_at) : s.status === 'scheduled' ? `Planned ${time(s.due_at)}` : ''])} /></>;
}

export function Preview({ path, rule }: { path?: string; rule?: any }) {
  const [data, setData] = useState<any[]>(), [error, setError] = useState(''), [show, setShow] = useState('in');
  useEffect(() => { (path ? api(path) : api('/api/preview', { body: { rule } })).then(setData, (e) => setError(e.message)); }, []);
  if (!data) return <Loading error={error} />;
  const n = (o: string) => data.filter((d) => d.outcome === o).length;
  return <><Tabs value={show} onChange={setShow} tabs={[['in', `Due now (${n('in')})`], ['missing', `Data to fix (${n('missing')})`], ['out', `Not due (${n('out')})`]]} /><Table label="Customers and reasons" head={['Customer', 'Account lead', 'Reason']} empty="No customers in this group." rows={data.filter((d) => d.outcome === show).map((d) => [<Link to={`/customers/${d.accountId}`}>{d.name}</Link>, d.lead ?? 'None', d.reason])} /></>;
}

const START = { name: '', rule: { type: 'milestone', dateField: 'first_contract_start', months: 5, windowDays: 30, filters: { status: ['Customer'], product: [], region: [] } }, approvalMode: 'per_account', leaderVersionId: null, userVersionId: null, policy: { approvalDays: 5, maxHoldDays: 60, maxHolds: 2, recontactDays: 90, headsupWaitDays: 5, linkDays: 45, alertHours: 48, sendHour: 9 }, gift: null,
  messages: [{ offsetDays: 0, subject: 'How are things going at {{company}}?', body: 'Hello {{first_name}},\n\nI would like to hear how things are going for you. The survey takes about three minutes.\n\nThank you,\n{{sender}}' }, { offsetDays: 7, subject: 'Your view matters to our team', body: 'Hello {{first_name}},\n\nI wrote last week to ask how things are going. If you have three minutes this week, I would be grateful.\n\n{{sender}}' }] };
const split = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

export function CampaignForm() {
  const { id } = useParams(), [q] = useSearchParams(), from = id ?? q.get('copy'), { me } = useMe(), nav = useNavigate();
  const { data: surveys } = useData('/api/surveys'), { data: old } = useData(from ? `/api/campaigns/${from}` : null), act = useAction();
  const [f, setF] = useState<any>(null), [filters, setFilters] = useState({ status: '', product: '', region: '' }), [preview, setPreview] = useState<string | null>(null), [due, setDue] = useState(false);
  useEffect(() => {
    if (f || (from && !old)) return;
    const next = old ? { name: id ? old.name : `${old.name} (copy)`, rule: old.rule, approvalMode: old.approval_mode, leaderVersionId: old.leader_version_id, userVersionId: old.user_version_id, policy: old.policy, senderName: old.sender_name, replyTo: old.reply_to, gift: old.gift, messages: old.messages.map((m: any) => ({ offsetDays: m.offset_days, subject: m.subject, body: m.body })) } : { ...START, senderName: me.user.name, replyTo: me.user.email };
    setF(next); setFilters({ status: (next.rule.filters.status ?? []).join(', '), product: (next.rule.filters.product ?? []).join(', '), region: (next.rule.filters.region ?? []).join(', ') });
  }, [old]);
  if (!f || !surveys) return <Page title="Campaign"><Loading /></Page>;
  const set = (x: any) => setF({ ...f, ...x }), rule = (x: any) => set({ rule: { ...f.rule, ...x } }), policy = (k: string, v: string) => set({ policy: { ...f.policy, [k]: Number(v) } });
  const full = () => { const r = { ...f.rule, filters: { status: split(filters.status), product: split(filters.product), region: split(filters.region) } }; return r.type === 'everyone' ? { type: 'everyone', filters: r.filters } : { type: 'milestone', dateField: r.dateField ?? 'first_contract_start', months: Number(r.months ?? 5), windowDays: Number(r.windowDays ?? 30), filters: r.filters }; };
  const versions = (a: string) => surveys.filter((s: any) => s.audience === a).flatMap((s: any) => s.versions.filter((v: any) => v.published).map((v: any) => [v.id, `${s.name}, version ${v.version}`] as [string, string]));
  const message = (i: number, x: any) => set({ messages: f.messages.map((m: any, k: number) => (k === i ? { ...m, ...x } : m)) });
  const numbers: [string, string][] = [['approvalDays', 'Days to decide'], ['maxHoldDays', 'Longest hold in days'], ['maxHolds', 'Holds for each account'], ['headsupWaitDays', 'Days to wait for the personal note'], ['recontactDays', 'Days between surveys for one person'], ['linkDays', 'Days a link works'], ['alertHours', 'Hours to handle an alert'], ['sendHour', 'First sending hour (24-hour clock)']];
  return (
    <Page title={id ? 'Edit campaign' : 'New campaign'}>
      <form onSubmit={(e) => { e.preventDefault(); void act.run(async () => { const r = await api(id ? `/api/campaigns/${id}` : '/api/campaigns', { method: id ? 'PUT' : 'POST', body: { ...f, rule: full() } }); nav(`/campaigns/${r.id}`); }); }}>
        <section className="panel"><Text label="Name" required value={f.name} onChange={(name) => set({ name })} />
          <Select label="Who gets it" value={f.rule.type} onChange={(type) => rule({ type })} options={[['milestone', 'Customers who reach a set age'], ['everyone', 'Every customer at once']]} />
          {f.rule.type === 'milestone' && <div className="inline"><Select label="Count from" value={f.rule.dateField ?? 'first_contract_start'} onChange={(dateField) => rule({ dateField })} options={[['first_contract_start', 'First contract start'], ['latest_contract_start', 'Latest contract start']]} /><Text label="Months" type="number" min={1} value={f.rule.months ?? 5} onChange={(months) => rule({ months })} /><Text label="Include up to this many days late" type="number" min={1} value={f.rule.windowDays ?? 30} onChange={(windowDays) => rule({ windowDays })} /></div>}
          <p className="hint">Leave a filter empty to include all values. Use a comma between values.</p><div className="inline">{(['status', 'product', 'region'] as const).map((k) => <Text key={k} label={k[0].toUpperCase() + k.slice(1)} value={filters[k]} onChange={(v) => setFilters({ ...filters, [k]: v })} />)}</div>
          <button type="button" className="plain" onClick={() => setDue(true)}>See who is due</button></section>
        <section className="panel"><h2>Surveys and approval</h2><div className="inline"><Select label="Leader survey" blank="None" value={f.leaderVersionId ?? ''} onChange={(v) => set({ leaderVersionId: v || null })} options={versions('leader')} /><Select label="User survey" blank="None" value={f.userVersionId ?? ''} onChange={(v) => set({ userVersionId: v || null })} options={versions('user')} /></div>
          <Select label="Who approves" value={f.approvalMode} onChange={(approvalMode) => set({ approvalMode })} options={[['per_account', 'The account lead decides for each customer'], ['whole_list', 'The campaign owner approves the whole list']]} /><div className="inline">{numbers.map(([k, l]) => <Text key={k} label={l} type="number" min={0} value={f.policy[k]} onChange={(v) => policy(k, v)} />)}</div></section>
        <section className="panel"><h2>Messages</h2><p className="hint">You can use {'{{first_name}}'}, {'{{company}}'} and {'{{sender}}'}. The survey button and the opt-out link are added for you. Messages stop when the person finishes or opts out.</p><div className="inline"><Text label="Sender name" required value={f.senderName} onChange={(senderName) => set({ senderName })} /><Text label="Replies go to" type="email" required value={f.replyTo} onChange={(replyTo) => set({ replyTo })} /></div>
          {f.messages.map((m: any, i: number) => <fieldset key={i} className="q"><legend>Message {i + 1}</legend>{i > 0 && <Text label="Days after the first message" type="number" min={1} value={m.offsetDays} onChange={(v) => message(i, { offsetDays: Number(v) })} />}<Text label="Subject" required value={m.subject} onChange={(subject) => message(i, { subject })} /><Area label="Text" rows={7} value={m.body} onChange={(body) => message(i, { body })} /><div className="buttons"><button type="button" className="plain" onClick={() => act.run(async () => setPreview((await api('/api/message-preview', { body: { subject: m.subject, body: m.body, senderName: f.senderName } })).html))}>See the email</button>{i > 0 && <button type="button" className="plain" onClick={() => set({ messages: f.messages.filter((_: any, k: number) => k !== i) })}>Remove</button>}</div></fieldset>)}
          {f.messages.length < 6 && <button type="button" className="plain" onClick={() => set({ messages: [...f.messages, { offsetDays: f.messages.at(-1).offsetDays + 7, subject: '', body: '' }] })}>Add a message</button>}</section>
        <section className="panel"><h2>Thank-you gift</h2><Check label="Offer a gift after the survey" checked={!!f.gift} onChange={(on) => set({ gift: on ? { amountCents: 2500, currency: 'USD', budgetCents: 100000 } : null })} />{f.gift && <div className="inline"><Text label="Amount" type="number" min={1} value={f.gift.amountCents / 100} onChange={(v) => set({ gift: { ...f.gift, amountCents: Math.round(Number(v) * 100) } })} /><Text label="Currency" value={f.gift.currency} onChange={(v) => set({ gift: { ...f.gift, currency: v.toUpperCase() } })} /><Text label="Total budget" type="number" min={0} value={f.gift.budgetCents / 100} onChange={(v) => set({ gift: { ...f.gift, budgetCents: Math.round(Number(v) * 100) } })} /></div>}</section>
        <ErrorLine>{act.error}</ErrorLine><div className="buttons"><button disabled={act.busy}>Save as a draft</button><Link className="button plain" to="/campaigns">Cancel</Link></div>
      </form>
      <Dialog title="The email" open={!!preview} onClose={() => setPreview(null)}><iframe title="Email preview" sandbox="" srcDoc={preview ?? ''} /><button className="plain" onClick={() => setPreview(null)}>Close</button></Dialog>
      <Dialog title="Who is due" open={due} onClose={() => setDue(false)}><Preview rule={full()} /><button className="plain" onClick={() => setDue(false)}>Close</button></Dialog>
    </Page>
  );
}
