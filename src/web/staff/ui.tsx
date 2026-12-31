import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { api } from '../api.ts';

export type Me = { user: { id: string; name: string; email: string; role: string; can_approve_quotes: boolean; can_approve_gifts: boolean }; demo: boolean; now: string; testMode: boolean; brand: any; version: string; nextReset: string | null; notices: { id: string; kind: string; title: string; path: string; created_at: string }[] };
export const MeContext = createContext<{ me: Me; reload: () => void }>(null!);
export const useMe = () => useContext(MeContext);
export const isWide = (m: Me) => ['administrator', 'campaign_owner'].includes(m.user.role);

export function useData<T = any>(path: string | null) {
  const [data, setData] = useState<T>(), [error, setError] = useState('');
  const reload = useCallback(async () => { if (!path) return; try { setData(await api(path)); setError(''); } catch (e: any) { setError(e.message); } }, [path]);
  useEffect(() => { setData(undefined); void reload(); }, [reload]);
  return { data, error, reload };
}
export function useAction() {
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<unknown>) => { setBusy(true); setError(''); try { await f(); return true; } catch (e: any) { setError(e.message); return false; } finally { setBusy(false); } };
  return { error, busy, run, setError };
}

export const WORDS: Record<string, string> = {
  awaiting: 'Waiting for a decision', held: 'On hold', approved: 'Approved, not sent yet', launched: 'Approved and sent', declined: 'Declined', cancelled: 'Stopped',
  scheduled: 'Scheduled', sending: 'Sending now', sent: 'Sent', delivered: 'Delivered', unknown: 'Unclear', failed: 'Refused', bounced: 'Did not arrive',
  invited: 'Invited', viewed: 'Viewed (estimate)', partial: 'Started, not finished', finished: 'Finished', waiting: 'Not sent yet', submitted: 'Finished', open: 'Open', closed: 'Closed',
  leader: 'Leader', user: 'User', neither: 'Neither', administrator: 'Administrator', campaign_owner: 'Campaign owner', manager: 'Manager', account_lead: 'Account lead',
  poor_relationship: 'Poor relationship', open_incident: 'Open incident', change_of_contact: 'Contact is changing', renewal_in_progress: 'Renewal in progress', other_timing: 'Another timing reason',
  contract_ending: 'Contract is ending', legal_dispute: 'Legal dispute', asked_not_to_be_surveyed: 'Asked not to be surveyed', not_a_customer: 'Not a real customer',
  left_company: 'Left the company', wrong_person: 'Wrong person', on_leave: 'On leave', duplicate: 'Duplicate', opted_out: 'Opted out', address_bounced: 'Address does not work', already_in_campaign: 'Already in this campaign', surveyed_recently: 'Surveyed recently', no_address: 'No email address', not_marked: 'Not marked as leader or user', no_survey: 'This campaign has no survey for this group', customer_left: 'No longer a customer', link_expired: 'Link expired', campaign_closed: 'Campaign closed', test_mode: 'Blocked by test mode', account_closed: 'Account stopped', restored_backup: 'A backup was restored', process_stopped: 'The tool stopped during the send', old_account_data: 'Waiting for new Salesforce data', address_failed: 'The address refused the message', delayed: 'Delivery is delayed', status_changed: 'Status changed', product_changed: 'Product changed', region_changed: 'Region changed', source_changed: 'Removed from Salesforce',
  low_score: 'Low score', anger: 'Anger', leaving: 'May leave', urgent: 'Urgent problem', none: 'No concern', resolved: 'Resolved', plan_agreed: 'Plan agreed with the customer', no_action_needed: 'No action needed', customer_leaving: 'Customer is leaving', false_alarm: 'False alarm',
  allowed: 'Publicity allowed', needs_approval: 'Needs written approval', prohibited: 'Publicity prohibited', offered: 'Offered', review: 'Waiting for review', accepted: 'Accepted', accept: 'Gift card', donate: 'Donation', decline: 'No gift', approve: 'Approved', hold: 'Held', remove_contact: 'Removed a contact',
  draft: 'Draft', active: 'Running', paused: 'Paused', very_fast: 'Answered very fast', same_as_another: 'Same answers as another reply', positive: 'Positive', mixed: 'Mixed', negative: 'Negative', unclear: 'Unclear', email: 'Email', chat: 'Chat', text: 'Text message', call: 'Phone call', meeting: 'Meeting', recipient: 'The person', mail_program: 'Mail program button', staff: 'Staff', complaint: 'Spam complaint',
};
export const word = (k: string | null | undefined) => (k ? (WORDS[k] ?? k.replace(/_/g, ' ')) : '');
const TONE: Record<string, string> = { awaiting: 'warn', held: 'warn', declined: 'quiet', cancelled: 'quiet', launched: 'good', finished: 'good', submitted: 'good', delivered: 'good', unknown: 'bad', failed: 'bad', bounced: 'bad', open: 'warn', urgent: 'bad', leaving: 'bad', anger: 'bad', low_score: 'warn', active: 'good', review: 'warn', prohibited: 'bad', allowed: 'good', needs_approval: 'warn' };
export const Tag = ({ k, tone }: { k: string; tone?: string }) => <span className={`tag ${tone ?? TONE[k] ?? ''}`}>{word(k)}</span>;

export const day = (d: string | null | undefined) => (d ? new Date(d.length === 10 ? d + 'T12:00:00' : d).toLocaleDateString('en', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
export const time = (d: string | null | undefined) => (d ? new Date(d).toLocaleString('en', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');

export function Page({ title, intro, actions, children }: { title: string; intro?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  useEffect(() => { document.title = `${title} | Customer Surveys`; }, [title]);
  return <><div className="page-head"><div><h1>{title}</h1>{intro && <p className="intro">{intro}</p>}</div>{actions && <div className="buttons">{actions}</div>}</div>{children}</>;
}
export const Loading = ({ error }: { error?: string }) => (error ? <p className="error" role="alert">{error}</p> : <p role="status" className="muted">Loading</p>);
export const ErrorLine = ({ children }: { children: ReactNode }) => <div role="alert">{children ? <p className="error">{children}</p> : null}</div>;
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;

export function Table({ head, rows, label, empty = 'Nothing here yet.' }: { head: string[]; rows: (ReactNode[] | null)[]; label: string; empty?: string }) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return <div className="table" tabIndex={0} role="region" aria-label={label}><table><thead><tr>{head.map((h, i) => <th key={i} scope="col">{h}</th>)}</tr></thead><tbody>{rows.map((r, i) => r && <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table></div>;
}
export function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string, hintId?: string) => ReactNode }) {
  const id = useId();
  return <div className="field"><label htmlFor={id}>{label}</label>{children(id, hint ? id + 'h' : undefined)}{hint && <p className="hint" id={id + 'h'}>{hint}</p>}</div>;
}
export const Text = ({ label, hint, value, onChange, type = 'text', ...rest }: { label: string; hint?: string; value: string | number; onChange: (v: string) => void; type?: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'>) =>
  <Field label={label} hint={hint}>{(id, h) => <input id={id} aria-describedby={h} type={type} value={value} onChange={(e) => onChange(e.target.value)} {...rest} />}</Field>;
export const Area = ({ label, hint, value, onChange, rows = 4 }: { label: string; hint?: string; value: string; onChange: (v: string) => void; rows?: number }) =>
  <Field label={label} hint={hint}>{(id, h) => <textarea id={id} aria-describedby={h} rows={rows} value={value} onChange={(e) => onChange(e.target.value)} />}</Field>;
export const Select = ({ label, hint, value, onChange, options, blank }: { label: string; hint?: string; value: string; onChange: (v: string) => void; options: [string, string][]; blank?: string }) =>
  <Field label={label} hint={hint}>{(id, h) => <select id={id} aria-describedby={h} value={value} onChange={(e) => onChange(e.target.value)}>{blank !== undefined && <option value="">{blank}</option>}{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}</Field>;
export const Check = ({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) => <label className="check"><input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />{label}</label>;

export function Dialog({ title, open, onClose, children, wide }: { title: string; open: boolean; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => { const d = ref.current!; if (open && !d.open) d.showModal(); if (!open && d.open) d.close(); }, [open]);
  return <dialog ref={ref} className={wide ? 'wide' : undefined} aria-labelledby={id} onClose={onClose}>{open && <><h2 id={id}>{title}</h2>{children}</>}</dialog>;
}
export function Tabs({ tabs, value, onChange }: { tabs: [string, string][]; value: string; onChange: (v: string) => void }) {
  return <nav className="tabs" aria-label="Sections">{tabs.map(([k, l]) => <button key={k} aria-current={k === value ? 'page' : undefined} onClick={() => onChange(k)}>{l}</button>)}</nav>;
}
/** Saves rows as a CSV file. A cell that starts with a formula sign gets a quote mark first, so a spreadsheet program does not run it. */
export function download(name: string, head: string[], rows: (string | number | null | undefined)[][]) {
  const cell = (v: string | number | null | undefined) => { let t = String(v ?? ''); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const url = URL.createObjectURL(new Blob(['\ufeff' + [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const Export = ({ name, head, rows, label = 'Download as a spreadsheet file' }: { name: string; head: string[]; rows: () => (string | number | null | undefined)[][]; label?: string }) => <button type="button" className="plain" onClick={() => download(name, head, rows())}>{label}</button>;
export const Stat = ({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) => <div className="stat"><dt>{label}</dt><dd>{value}</dd>{note && <dd className="note">{note}</dd>}</div>;
