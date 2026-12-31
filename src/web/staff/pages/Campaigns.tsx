import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { api } from '../../api.ts';
import { Area, Check, day, Dialog, ErrorLine, Export, isWide, Loading, Page, Select, Table, Tabs, Tag, Text, time, useAction, useData, useMe, word } from '../ui.tsx';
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
  const tabs: [string, string][] = [['report', 'Report'], ['accounts', 'Accounts'], ['approvals', 'Approvals'], ['sends', 'Messages'], ...(wide ? [['preview', 'Who is due'] as [string, string]] : []), ['setup', 'Setup']];
  return (
    <Page title={c.name} intro={<><Tag k={c.status} /> {ruleText(c.rule)}</>} actions={wide && <>
      {c.status === 'draft' && <><Link className="button plain" to={`/campaigns/${id}/edit`}>Edit</Link><button disabled={act.busy} onClick={() => status('active')}>Start the campaign</button></>}
      {c.status !== 'draft' && <a className="button plain" href={`/api/campaigns/${id}/report.csv`}>Download results</a>}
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
    <div className="row"><p className="hint">Open a customer to approve, hold or decline it, or to change who gets the survey.</p><Export name="approvals.csv" head={['Customer', 'Status', 'Account lead', 'Now with', 'Decide by', 'Held until', 'Approved', 'Customer was told']} rows={() => data.map((e: any) => [e.account, word(e.status), e.lead, e.status === 'awaiting' ? e.approver : '', e.decide_by?.slice(0, 10), e.hold_until, e.approved_at?.slice(0, 10), e.headsup_at?.slice(0, 10)])} /></div>
    <Table label="Approvals" head={['Account', 'Status', 'Account lead', 'Now with', 'Date', 'Customer was told']} rows={data.map((e: any) => [<Link to={`/approvals/${e.id}`}>{e.account}</Link>, <Tag k={e.status} />, e.lead, e.status === 'awaiting' ? e.approver : '', e.status === 'awaiting' ? `Decide by ${day(e.decide_by)}` : e.status === 'held' ? `Until ${day(e.hold_until)}` : day(e.approved_at), day(e.headsup_at)])} /></>;
}

const local = (d: string) => { const t = new Date(d); return new Date(+t - t.getTimezoneOffset() * 60e3).toISOString().slice(0, 16); };
function Sends({ id }: { id: string }) {
  const { me } = useMe(), { data, error, reload } = useData(`/api/campaigns/${id}/sends`), act = useAction(), [show, setShow] = useState(''), [move, setMove] = useState<any>(null), [at, setAt] = useState('');
  if (!data) return <Loading error={error} />;
  const wide = isWide(me), unclear = data.filter((s: any) => ['unknown', 'failed'].includes(s.status)), list = data.filter((s: any) => !show || s.status === show);
  const settle = (s: any, answer: string) => act.run(async () => { await api(`/api/sends/${s.id}/resolve`, { body: { answer } }); await reload(); });
  const states = [...new Set<string>(data.map((s: any) => s.status))].map((k) => [k, `${word(k)} (${data.filter((s: any) => s.status === k).length})`] as [string, string]);
  return <>{unclear.length > 0 && <section className="panel"><h2>Needs a check</h2><p>The tool does not know if these messages arrived, or the provider refused them. It never sends them again by itself. Look in your email provider’s log, then choose.</p><ErrorLine>{act.error}</ErrorLine><ul className="plain-list">{unclear.map((s: any) => <li key={s.id} className="row"><div><strong>{s.person}</strong>, {s.account}. Message {s.step}. <Tag k={s.status} /><div className="small muted">{time(s.claimed_at)}. {word(s.detail)}</div></div>{wide && <div className="buttons">{s.status === 'unknown' && <button className="plain" disabled={act.busy} onClick={() => settle(s, 'was_sent')}>It was sent</button>}<button className="plain" disabled={act.busy} onClick={() => settle(s, 'send_again')}>Send it again</button></div>}</li>)}</ul></section>}
    <p className="hint">This list has the messages that went out and the messages that are planned. A reminder is planned only when the message before it went out, and it is cancelled when the person finishes the survey.{wide && ' You can move a planned message to a different time.'}</p>
    <div className="row"><Select label="Show" blank={`All messages (${data.length})`} value={show} onChange={setShow} options={states} /><Export name="messages.csv" head={['Person', 'Customer', 'Message', 'Status', 'Planned for', 'Sent', 'Note']} rows={() => list.map((s: any) => [s.person, s.account, s.step, word(s.status), s.status === 'scheduled' ? s.due_at : '', s.sent_at, word(s.detail)])} /></div>
    <Table label="Messages" head={['Person', 'Account', 'Message', 'Status', 'When', ...(wide ? [''] : [])]} empty="No messages yet. The first message goes out after a customer is approved." rows={list.map((s: any) => [s.person, s.account, s.step === 1 ? '1, invitation' : `${s.step}, reminder`, <><Tag k={s.status} />{s.detail && s.status !== 'unknown' && <div className="small muted">{word(s.detail)}</div>}</>, s.sent_at ? time(s.sent_at) : s.status === 'scheduled' ? `Planned ${time(s.due_at)}` : '', ...(wide ? [s.status === 'scheduled' ? <button className="link" onClick={() => { act.setError(''); setAt(local(s.due_at)); setMove(s); }}>Change the time</button> : ''] : [])])} />
    <Dialog title="Change the time" open={!!move} onClose={() => setMove(null)}>{move && <><p>Message {move.step} to {move.person} at {move.account}. The time is in your own time zone. The message leaves at the first sending run after this time, if the person has not finished the survey or opted out.</p><Text label="Send at" type="datetime-local" value={at} onChange={setAt} /><ErrorLine>{act.error}</ErrorLine><div className="buttons"><button disabled={act.busy || !at} onClick={() => act.run(async () => { await api(`/api/sends/${move.id}/reschedule`, { body: { at: new Date(at).toISOString() } }); setMove(null); await reload(); })}>Save the time</button><button className="plain" onClick={() => setMove(null)}>Cancel</button></div></>}</Dialog></>;
}

export function Preview({ path, rule }: { path?: string; rule?: any }) {
  const [data, setData] = useState<any[]>(), [error, setError] = useState(''), [show, setShow] = useState('in');
  useEffect(() => { (path ? api(path) : api('/api/preview', { body: { rule } })).then(setData, (e) => setError(e.message)); }, []);
  if (!data) return <Loading error={error} />;
  const n = (o: string) => data.filter((d) => d.outcome === o).length, live = !!path && show === 'in';
  return <><Tabs value={show} onChange={setShow} tabs={[['in', `Due now (${n('in')})`], ['missing', `Data to fix (${n('missing')})`], ['out', `Not due (${n('out')})`]]} />
    {live && <p className="hint">Each customer that is due gets an approval. Open the approval to approve, hold or decline the customer, or to change who gets the survey.</p>}
    <Table label="Customers and reasons" head={['Customer', 'Account lead', 'Reason', ...(live ? ['Approval', 'Action'] : [])]} empty="No customers in this group." rows={data.filter((d) => d.outcome === show).map((d) => [<Link to={`/customers/${d.accountId}`}>{d.name}</Link>, d.lead ?? 'None', d.reason, ...(live ? [d.approval ? <Tag k={d.approval} /> : 'Starts when the campaign runs', d.approvalId ? <Link to={`/approvals/${d.approvalId}`}>{['awaiting', 'held'].includes(d.approval) ? 'Decide' : 'Open'}</Link> : ''] : [])])} /></>;
}

const START = { name: '', rule: { type: 'milestone', dateField: 'first_contract_start', months: 5, windowDays: 30, filters: { status: ['Customer'], product: [], region: [] } }, approvalMode: 'per_account', leaderVersionId: null, userVersionId: null, policy: { approvalDays: 5, maxHoldDays: 60, maxHolds: 2, recontactDays: 90, headsupWaitDays: 5, linkDays: 45, alertHours: 48, sendHour: 9 }, gift: null,
  messages: [{ offsetDays: 0, subject: 'How are things going at {{company}}?', body: 'Hello {{first_name}},\n\nI would like to hear how things are going for you. The survey takes about three minutes.\n\nThank you,\n{{sender}}' }, { offsetDays: 7, subject: 'Your view matters to our team', body: 'Hello {{first_name}},\n\nI wrote last week to ask how things are going. If you have three minutes this week, I would be grateful.\n\n{{sender}}' }] };
const STEPS = ['Customers', 'Survey and rules', 'Messages', 'Gift and save'];
const SETTINGS: { title: string; fields: [string, string, string][] }[] = [
  { title: 'Approval', fields: [
    ['approvalDays', 'Days to decide', 'The account lead has this many days to approve, hold or decline a customer. After that, the decision passes to their stand-in, then to their manager.'],
    ['maxHoldDays', 'Longest hold (days)', 'A lead who holds a customer chooses an end date. The date can be at most this many days away.'],
    ['maxHolds', 'Holds for each customer', 'How many times a lead can hold the same customer in this campaign. After that, the lead must approve or decline.'],
    ['headsupWaitDays', 'Days for the personal note', 'After approval, the first email waits this many days so the lead can tell the customer about the survey. It goes at once when the lead records that they did.'],
  ] },
  { title: 'Sending', fields: [
    ['recontactDays', 'Days between surveys', 'A person who got a survey from a different campaign in the last this many days is left out.'],
    ['linkDays', 'Days a link works', 'The survey link in the email stops working after this many days.'],
    ['sendHour', 'First sending hour', 'Emails go out from this hour on weekdays, in the time zone of the person who gets them. 9 is 9:00 in the morning.'],
  ] },
  { title: 'Unhappy customers', fields: [
    ['alertHours', 'Hours to handle an alert', 'A low score or an angry comment opens an alert for the account lead. The lead has this many hours to record what they did. After that, their manager is told.'],
  ] },
];

/** Check boxes for one filter. No box selected means all values. */
function Pick({ label, values, chosen, onChange }: { label: string; values: string[]; chosen: string[]; onChange: (v: string[]) => void }) {
  const all = [...new Set([...values, ...chosen])].sort();
  return <fieldset className="pick"><legend>{label}</legend><Check label="All" checked={!chosen.length} onChange={() => onChange([])} />{all.map((v) => <Check key={v} label={v} checked={chosen.includes(v)} onChange={(on) => onChange(on ? [...chosen, v] : chosen.filter((x) => x !== v))} />)}</fieldset>;
}

export function CampaignForm() {
  const { id } = useParams(), [q] = useSearchParams(), from = id ?? q.get('copy'), { me } = useMe(), nav = useNavigate();
  const { data: surveys } = useData('/api/surveys'), { data: customers } = useData('/api/accounts'), { data: old } = useData(from ? `/api/campaigns/${from}` : null), act = useAction();
  const [f, setF] = useState<any>(null), [step, setStep] = useState(0), [preview, setPreview] = useState<string | null>(null), [due, setDue] = useState(false);
  useEffect(() => {
    if (f || (from && !old)) return;
    setF(old ? { name: id ? old.name : `${old.name} (copy)`, rule: old.rule, approvalMode: old.approval_mode, leaderVersionId: old.leader_version_id, userVersionId: old.user_version_id, policy: old.policy, senderName: old.sender_name, replyTo: old.reply_to, gift: old.gift, messages: old.messages.map((m: any) => ({ offsetDays: m.offset_days, subject: m.subject, body: m.body })) } : { ...START, senderName: me.user.name, replyTo: me.user.email });
  }, [old]);
  if (!f || !surveys || !customers) return <Page title="Campaign"><Loading /></Page>;
  const set = (x: any) => setF({ ...f, ...x }), rule = (x: any) => set({ rule: { ...f.rule, ...x } }), policy = (k: string, v: string) => set({ policy: { ...f.policy, [k]: Number(v) } });
  const chosen = (k: string): string[] => f.rule.filters?.[k] ?? [], values = (k: string): string[] => customers.accounts.map((a: any) => a[k]).filter(Boolean);
  const full = () => { const r = f.rule, filters = { status: chosen('status'), product: chosen('product'), region: chosen('region') }; return r.type === 'everyone' ? { type: 'everyone', filters } : { type: 'milestone', dateField: r.dateField ?? 'first_contract_start', months: Number(r.months ?? 5), windowDays: Number(r.windowDays ?? 30), filters }; };
  const versions: [string, string, string][] = surveys.flatMap((s: any) => s.versions.filter((v: any) => v.published).map((v: any) => [v.id, `${s.name}, version ${v.version} (for ${s.audience === 'leader' ? 'leaders' : 'users'})`, s.audience]));
  const both = f.leaderVersionId && f.userVersionId, survey = f.leaderVersionId ?? f.userVersionId ?? '';
  const choose = (v: string) => { const a = versions.find((x) => x[0] === v)?.[2]; set({ leaderVersionId: a === 'leader' ? v : null, userVersionId: a === 'user' ? v : null }); };
  const message = (i: number, x: any) => set({ messages: f.messages.map((m: any, k: number) => (k === i ? { ...m, ...x } : m)) });
  const save = () => { if (!f.name.trim()) { setStep(0); act.setError('Give the campaign a name.'); return; } void act.run(async () => { const r = await api(id ? `/api/campaigns/${id}` : '/api/campaigns', { method: id ? 'PUT' : 'POST', body: { ...f, rule: full() } }); nav(`/campaigns/${r.id}`); }); };
  const name = versions.find((x) => x[0] === survey)?.[1];
  return (
    <Page title={id ? 'Edit campaign' : 'New campaign'} intro="Work through the four steps in order, or open any step. You can save a draft at each step and finish later.">
      <ol className="steps">{STEPS.map((t, i) => <li key={t}><button type="button" aria-current={i === step ? 'step' : undefined} onClick={() => { act.setError(''); setStep(i); }}>{i + 1}. {t}</button></li>)}</ol>
      <form onSubmit={(e) => { e.preventDefault(); if (step < 3) setStep(step + 1); else save(); }}>
        {step === 0 && <section className="panel"><h2>Which customers get the survey</h2><Text label="Campaign name" value={f.name} onChange={(name) => set({ name })} />
          <Select label="Who gets it" value={f.rule.type} onChange={(type) => rule({ type })} options={[['milestone', 'Customers who reach a set age'], ['everyone', 'Every customer at once']]} />
          {f.rule.type === 'milestone' && <div className="inline"><Select label="Count from" value={f.rule.dateField ?? 'first_contract_start'} onChange={(dateField) => rule({ dateField })} options={[['first_contract_start', 'First contract start'], ['latest_contract_start', 'Latest contract start']]} /><Text label="Months" type="number" min={1} value={f.rule.months ?? 5} onChange={(months) => rule({ months })} /><Text label="Days late allowed" hint="A customer who passed the age by up to this many days is still included." type="number" min={1} value={f.rule.windowDays ?? 30} onChange={(windowDays) => rule({ windowDays })} /></div>}
          <h3>Only these customers</h3><p className="hint">The values come from your customer records. Choose All to apply no limit.</p>
          <div className="picks">{(['status', 'product', 'region'] as const).map((k) => <Pick key={k} label={k[0].toUpperCase() + k.slice(1)} values={values(k)} chosen={chosen(k)} onChange={(v) => rule({ filters: { ...f.rule.filters, [k]: v } })} />)}</div>
          <button type="button" className="plain" onClick={() => setDue(true)}>See who is due</button></section>}
        {step === 1 && <section className="panel"><h2>Survey and rules</h2>
          <Select label="Survey" blank="Not chosen yet" value={survey} onChange={choose} options={versions.map(([v, l]) => [v, l] as [string, string])} hint="A campaign sends one survey. A leader survey goes to the people marked as leaders, and a user survey goes to the people marked as users. To ask both groups, make one campaign for each." />
          {both && <p className="hint">This campaign was made with two surveys. If you choose a survey here, the campaign keeps only that one.</p>}
          <p><Link to="/surveys">Make or change a survey</Link>. Save a draft first, so you do not lose this campaign.</p>
          <Select label="Who approves" value={f.approvalMode} onChange={(approvalMode) => set({ approvalMode })} options={[['per_account', 'The account lead decides for each customer'], ['whole_list', 'The campaign owner approves the whole list']]} hint="No customer gets an email before a person approves." />
          {SETTINGS.map((g) => <fieldset key={g.title}><legend>{g.title}</legend><div className="settings">{g.fields.map(([k, l, h]) => <Text key={k} label={l} hint={h} type="number" min={0} value={f.policy[k]} onChange={(v) => policy(k, v)} />)}</div></fieldset>)}</section>}
        {step === 2 && <section className="panel"><h2>Messages</h2><p>Message 1 goes out after approval. Each later message goes only to people who have not finished the survey. Messages stop when a person finishes or opts out.</p><p className="hint">You can use {'{{first_name}}'}, {'{{company}}'} and {'{{sender}}'}. The survey button and the opt-out link are added for you.</p><div className="inline"><Text label="Sender name" value={f.senderName} onChange={(senderName) => set({ senderName })} /><Text label="Replies go to" type="email" value={f.replyTo} onChange={(replyTo) => set({ replyTo })} /></div>
          {f.messages.map((m: any, i: number) => <fieldset key={i} className="q"><legend>{i === 0 ? 'Message 1: the invitation' : `Message ${i + 1}: a reminder to people who have not finished`}</legend>{i > 0 && <Text label="Days after the first message" type="number" min={1} value={m.offsetDays} onChange={(v) => message(i, { offsetDays: Number(v) })} />}<Text label="Subject" value={m.subject} onChange={(subject) => message(i, { subject })} /><Area label="Text" rows={7} value={m.body} onChange={(body) => message(i, { body })} /><div className="buttons"><button type="button" className="plain" onClick={() => act.run(async () => setPreview((await api('/api/message-preview', { body: { subject: m.subject, body: m.body, senderName: f.senderName } })).html))}>See the email</button>{i > 0 && <button type="button" className="plain" onClick={() => set({ messages: f.messages.filter((_: any, k: number) => k !== i) })}>Remove</button>}</div></fieldset>)}
          {f.messages.length < 6 && <button type="button" className="plain" onClick={() => set({ messages: [...f.messages, { offsetDays: f.messages.at(-1).offsetDays + 7, subject: '', body: '' }] })}>Add a reminder</button>}</section>}
        {step === 3 && <><section className="panel"><h2>Thank-you gift</h2><Check label="Offer a gift after the survey" checked={!!f.gift} onChange={(on) => set({ gift: on ? { amountCents: 2500, currency: 'USD', budgetCents: 100000 } : null })} />{f.gift && <div className="inline"><Text label="Amount" type="number" min={1} value={f.gift.amountCents / 100} onChange={(v) => set({ gift: { ...f.gift, amountCents: Math.round(Number(v) * 100) } })} /><Text label="Currency" value={f.gift.currency} onChange={(v) => set({ gift: { ...f.gift, currency: v.toUpperCase() } })} /><Text label="Total budget" hint="The tool stops offering gifts when the campaign reaches this total." type="number" min={0} value={f.gift.budgetCents / 100} onChange={(v) => set({ gift: { ...f.gift, budgetCents: Math.round(Number(v) * 100) } })} /></div>}</section>
          <section className="panel"><h2>Check and save</h2><ul><li>{ruleText(full())}</li><li>{name ? `Survey: ${name}.` : 'No survey chosen yet. You can save the draft, but the campaign cannot start without a survey.'}</li><li>{f.messages.length} {f.messages.length === 1 ? 'message' : 'messages'}, from {f.senderName}.</li><li>{f.gift ? `Gift: ${f.gift.amountCents / 100} ${f.gift.currency}.` : 'No gift.'}</li></ul><p>The campaign is saved as a draft. Nothing is sent until you start it and a person approves each customer.</p></section></>}
        <ErrorLine>{act.error}</ErrorLine>
        <div className="buttons">{step > 0 && <button type="button" className="plain" onClick={() => setStep(step - 1)}>Back</button>}{step < 3 && <button>Next: {STEPS[step + 1].toLowerCase()}</button>}<button type="button" className={step < 3 ? 'plain' : ''} disabled={act.busy} onClick={save}>Save as a draft</button><Link className="button plain" to="/campaigns">Cancel</Link></div>
      </form>
      <Dialog title="The email" open={!!preview} onClose={() => setPreview(null)}><iframe title="Email preview" sandbox="" srcDoc={preview ?? ''} /><button className="plain" onClick={() => setPreview(null)}>Close</button></Dialog>
      <Dialog wide title="Who is due" open={due} onClose={() => setDue(false)}>{due && <Preview rule={full()} />}<button className="plain" onClick={() => setDue(false)}>Close</button></Dialog>
    </Page>
  );
}
