import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../../api.ts';
import { Check, day, Dialog, ErrorLine, Export, isWide, Loading, Page, Select, Table, Tabs, Tag, Text, useAction, useData, useMe, word } from '../ui.tsx';

export function Accounts() {
  const { me } = useMe(), { data, error, reload } = useData('/api/accounts'), [find, setFind] = useState(''), [tab, setTab] = useState('all'), [open, setOpen] = useState(false);
  if (!data) return <Page title="Customers"><Loading error={error} /></Page>;
  const list = data.accounts.filter((a: any) => (a.name + ' ' + (a.lead ?? '')).toLowerCase().includes(find.toLowerCase()));
  return (
    <Page title="Customers" intro={data.lastImport ? `Last read ${day(data.lastImport.finished_at)} from ${data.lastImport.source === 'file' ? 'a file' : 'Salesforce'}.${data.lastImport.ok ? '' : ' The last read failed.'}` : 'No customers yet.'} actions={isWide(me) && <button onClick={() => setOpen(true)}>Import a file</button>}>
      {isWide(me) && <Tabs value={tab} onChange={setTab} tabs={[['all', `All (${data.accounts.length})`], ['fix', `Data to fix (${data.missing.length})`], ...(data.lastImport?.problems?.length ? [['import', `Notes from the last read (${data.lastImport.problems.length})`] as [string, string]] : [])]} />}
      {tab === 'fix' ? <><p>These customers match a running campaign, but the tool cannot tell if they are due. Correct the data at its source and read it again.</p><Table label="Data to fix" head={['Customer', 'Campaign', 'What is wrong']} empty="Nothing to fix." rows={data.missing.map((m: any) => [<Link to={`/customers/${m.account_id}`}>{m.name}</Link>, m.campaign, m.reason])} /></>
        : tab === 'import' ? <ul>{data.lastImport.problems.map((p: string, i: number) => <li key={i}>{p}</li>)}</ul>
        : <><div className="row"><Text label="Find a customer or account lead" type="search" value={find} onChange={setFind} /><Export name="customers.csv" head={['Customer', 'Number', 'Status', 'Product', 'Region', 'Account lead', 'First contract', 'Latest contract', 'People']} rows={() => list.map((a: any) => [a.name, a.external_id, a.status, a.product, a.region, a.lead, a.dates.first_contract_start, a.dates.latest_contract_start, a.people])} /></div><Table label="Customers" head={['Customer', 'Status', 'Product', 'Region', 'Account lead', 'First contract', 'People']} rows={list.map((a: any) => [<Link to={`/customers/${a.id}`}>{a.name}</Link>, a.removed_at ? 'Removed from Salesforce' : a.status, a.product, a.region, a.lead ?? 'None', a.dates.first_contract_start, a.people])} /></>}
      <Dialog title="Import customers from a file" open={open} onClose={() => setOpen(false)}><ImportForm done={() => { setOpen(false); void reload(); }} /></Dialog>
    </Page>
  );
}
function ImportForm({ done }: { done: () => void }) {
  const act = useAction(), [csv, setCsv] = useState(''), [r, setR] = useState<any>(null);
  return <><p>Use a CSV file with one line for each contact. It needs the columns account_id and account_name. It can also have status, product, region, timezone, lead_email, first_contract_start, latest_contract_start, contact_name, contact_email, contact_title, contact_role and contact_opted_out. Write dates as 2026-08-15.</p>
    <p><input type="file" accept=".csv,text/csv" aria-label="CSV file" onChange={(e) => { const f = e.target.files?.[0]; setR(null); if (f) void f.text().then((t) => { setCsv(t); return act.run(async () => setR(await api('/api/import', { body: { csv: t, apply: false } }))); }); }} /></p>
    {r && <><p>The file has {r.accounts} customers and {r.contacts} contacts.</p>{r.problems.length > 0 && <><h3>Check these lines</h3><ul style={{ maxHeight: '12rem', overflow: 'auto' }}>{r.problems.slice(0, 100).map((p: string, i: number) => <li key={i}>{p}</li>)}</ul></>}</>}
    <ErrorLine>{act.error}</ErrorLine><button disabled={!r || act.busy} onClick={() => act.run(async () => { await api('/api/import', { body: { csv, apply: true } }); done(); })}>Import</button></>;
}

export function Account() {
  const { id } = useParams(), { me } = useMe(), { data: a, error, reload } = useData(`/api/accounts/${id}`), act = useAction(), [del, setDel] = useState<any>(null), [result, setResult] = useState('');
  if (!a) return <Page title="Customer"><Loading error={error} /></Page>;
  const policy = (x: any) => act.run(async () => { await api(`/api/accounts/${id}/policy`, { method: 'PUT', body: { publicity: a.publicity, giftsAllowed: a.gifts_allowed, ...x } }); await reload(); });
  const admin = me.user.role === 'administrator';
  return (
    <Page title={a.name} intro={`${a.status ?? 'No status'}. Account lead: ${a.lead ?? 'none'}. First contract: ${a.dates.first_contract_start ?? 'no date'}. Data read ${day(a.source_read_at)}.`}>
      <p role="status">{result}</p>
      <div className="two"><section className="panel"><h2>Replies</h2><Table label="Replies" head={['Person', 'Group', 'Survey', 'Status']} rows={a.responses.map((r: any) => [<Link to={`/responses/${r.id}`}>{r.person}</Link>, word(r.audience), r.campaign, <Tag k={r.status} />])} empty="No replies yet." /></section>
        <section className="panel"><h2>What the contract allows</h2>{a.canSetPolicy ? <><Select label="Publicity" hint="A quote from this customer cannot be used while this is unknown." value={a.publicity} onChange={(publicity) => policy({ publicity })} options={[['unknown', 'Unknown, nobody has checked'], ['allowed', 'Publicity allowed'], ['needs_approval', 'Needs written approval'], ['prohibited', 'Publicity prohibited']]} /><Check label="This customer may receive gifts" checked={a.gifts_allowed} onChange={(giftsAllowed) => policy({ giftsAllowed })} /></> : <p>{word(a.publicity)}. {a.gifts_allowed ? 'Gifts are allowed.' : 'Gifts are not allowed.'}</p>}{a.publicity_set_by && <p className="small muted">Set by {a.publicity_set_by} on {day(a.publicity_set_at)}.</p>}<ErrorLine>{act.error}</ErrorLine></section></div>
      <section className="panel" style={{ marginTop: '1.25rem' }}><h2>Surveys</h2><Table label="Surveys" head={['Campaign', 'Quarter', 'Status']} rows={a.surveys.map((s: any) => [<Link to={`/approvals/${s.id}`}>{s.campaign}</Link>, s.cohort, <Tag k={s.status} />])} empty="This customer is not in a campaign." /></section>
      <section className="panel"><h2>People</h2><Table label="People" head={['Name', 'Email', 'Title', 'Group', 'Notes', ...(admin ? ['Their data'] : [])]} rows={a.people.map((p: any) => [p.name, p.email, p.title, p.role ? `${word(p.role)}${p.mark_source === 'lead' ? ' (set by the lead)' : ''}` : 'Not marked', [p.source_opted_out && 'Opted out', p.departed && 'Left the company', p.bounced_at && 'Address does not work'].filter(Boolean).join(', '), ...(admin ? [<span className="buttons"><a href={`/api/people/${p.id}/export`}>Export</a><button className="link" onClick={() => setDel(p)}>Delete</button></span>] : [])])} /></section>
      <Dialog title={`Delete ${del?.name ?? ''}`} open={!!del} onClose={() => setDel(null)}><p>This deletes the person, their answers, alerts and gift records. It cannot be undone. Report numbers will change. The tool keeps a code made from the address so it never writes to them again.</p><p>Copies stay in backups until those expire. If Claude read their comments, Anthropic can keep a copy for a time set in its terms.</p><ErrorLine>{act.error}</ErrorLine><div className="buttons"><button className="danger" disabled={act.busy} onClick={() => act.run(async () => { const r = await api(`/api/people/${del.id}`, { method: 'DELETE' }); setDel(null); setResult(r.quoteWasUsedIn.length ? `Deleted. Remove their quote from: ${r.quoteWasUsedIn.join(', ')}.` : 'Deleted.'); await reload(); })}>Delete this person</button><button className="plain" onClick={() => setDel(null)}>Cancel</button></div></Dialog>
    </Page>
  );
}

export function OptOuts() {
  const { data, error, reload } = useData('/api/opt-outs'), act = useAction(), [email, setEmail] = useState('');
  return <Page title="Opt-outs" intro="These addresses never get a survey email. The list applies to every campaign."><form className="panel" onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await api('/api/opt-outs', { body: { email } }); setEmail(''); await reload(); }); }}><Text label="Add an address" type="email" value={email} onChange={setEmail} /><ErrorLine>{act.error}</ErrorLine><button disabled={!email || act.busy}>Add to the list</button></form>
    {!data ? <Loading error={error} /> : <><Table label="Opt-outs" head={['Address', 'Added by', 'Date', 'In Salesforce']} empty="Nobody has opted out." rows={data.map((o: any) => [o.email ?? 'Deleted person', word(o.source), day(o.created_at), o.source_system_updated_at ? day(o.source_system_updated_at) : 'Not updated'])} /><p className="small muted">The Salesforce connection only reads. Mark these people as opted out in Salesforce by hand.</p></>}</Page>;
}
