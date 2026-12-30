import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api } from '../api.ts';
import { say } from '../../shared/survey.ts';
import { Runner } from './Runner.tsx';
import './survey.css';

const [, kind, token] = location.pathname.split('/');
const base = `/api/survey/${token}`;
type Brand = { companyName: string; logo: string | null; primary: string; onPrimary: string; background: string; text: string };

function useBrand(brand?: Brand) {
  useEffect(() => {
    if (!brand) return;
    const s = document.documentElement.style;
    s.setProperty('--primary', brand.primary); s.setProperty('--on-primary', brand.onPrimary); s.setProperty('--background', brand.background); s.setProperty('--text', brand.text);
    document.title = `${brand.companyName} survey`;
  }, [brand]);
}
const Frame = ({ brand, children }: { brand?: Brand; children: React.ReactNode }) => (
  <><header>{brand && (brand.logo ? <img src={brand.logo} alt={brand.companyName} /> : <strong>{brand.companyName}</strong>)}</header><main>{children}</main></>
);
function Heading({ children }: { children: React.ReactNode }) { const r = useRef<HTMLHeadingElement>(null); useEffect(() => r.current?.focus(), []); return <h1 ref={r} tabIndex={-1}>{children}</h1>; }

function Survey() {
  const [first, setFirst] = useState<any>(), [data, setData] = useState<any>(), [stage, setStage] = useState<'start' | 'code' | 'survey' | 'after'>('start');
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [code, setCode] = useState('');
  useBrand(first?.brand);
  useEffect(() => { api(base).then(setFirst, (e) => setError(e.message)); }, []);
  useEffect(() => {
    // A scroll, a tap or a key shows that somebody uses the page. A plain visit sends nothing.
    let sent = false;
    const seen = () => { if (!sent) { sent = true; void api(`${base}/viewed`, { body: {} }).catch(() => {}); } };
    const events = ['scroll', 'pointerdown', 'keydown'] as const;
    events.forEach((e) => addEventListener(e, seen, { passive: true, once: true }));
    return () => events.forEach((e) => removeEventListener(e, seen));
  }, []);

  const run = async (f: () => Promise<void>) => { setBusy(true); setError(''); try { await f(); } catch (e: any) { setError(e.message); } finally { setBusy(false); } };
  const open = () => run(async () => {
    const d = await api(`${base}/open`, { body: {} });
    if (d.needsCode) { await api(`${base}/code`, { body: {} }); setStage('code'); return; }
    setData(d); setStage(d.finished ? 'after' : 'survey');
  });

  if (!first) return <Frame>{error ? <><h1>This survey is not available</h1><p>{error}</p></> : <p role="status">Loading</p>}</Frame>;
  if (stage === 'code') return (
    <Frame brand={first.brand}>
      <Heading>Enter your code</Heading>
      <p>This survey was already started in another browser. We sent a six-digit code to the address that received the invitation.</p>
      <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await api(`${base}/code/check`, { body: { code } }); await open(); }); }}>
        <label className="field">Code<input type="text" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} maxLength={6} /></label>
        <p className="error" role="alert">{error}</p>
        <div className="actions"><button type="button" className="secondary" disabled={busy} onClick={() => void run(async () => { await api(`${base}/code`, { body: {} }); })}>Send a new code</button><button disabled={busy || code.length < 6}>Continue</button></div>
      </form>
    </Frame>
  );
  if (stage === 'survey') return (
    <Frame brand={first.brand}>
      <Runner survey={data.survey} start={data.answers} save={async (id, value) => { await api(`${base}/answers/${id}`, { method: 'PUT', body: { value } }); }} submit={async () => { setData({ ...data, after: await api(`${base}/submit`, { body: {} }) }); setStage('after'); }} />
    </Frame>
  );
  if (stage === 'after') return <Frame brand={first.brand}><After data={data} update={(after) => setData({ ...data, after })} /></Frame>;
  return (
    <Frame brand={first.brand}>
      <h1>{first.returning ? 'Welcome back' : 'Tell us how it is going'}</h1>
      <p>{first.brand.companyName} would like to hear about your experience. Your answers save as you go, so you can stop and come back in this browser.</p>
      <p>Your answers are not anonymous. The team that looks after your account will see your name and what you write.</p>
      {first.privacyUrl && <p><a href={first.privacyUrl} rel="noreferrer">Read the privacy notice</a></p>}
      <p className="error" role="alert">{error}</p>
      <div className="actions"><button onClick={open} disabled={busy}>{first.returning ? 'Continue' : 'Start the survey'}</button></div>
    </Frame>
  );
}

function After({ data, update }: { data: any; update: (a: any) => void }) {
  const { quotes, gift } = data.after;
  return (
    <>
      <Heading>{say(data.survey.thanks)}</Heading>
      <p>Your answers were sent. You can close this page, or choose from the options below.</p>
      {gift && <Gift gift={gift} update={update} />}
      {quotes.map((q: any) => <Quote key={q.questionId} q={q} data={data} update={update} />)}
    </>
  );
}
function Gift({ gift, update }: { gift: any; update: (a: any) => void }) {
  const [error, setError] = useState('');
  const amount = new Intl.NumberFormat('en', { style: 'currency', currency: gift.currency, maximumFractionDigits: 0 }).format(gift.amount);
  const choose = (choice: string) => api(`${base}/gift`, { body: { choice } }).then(update, (e) => setError(e.message));
  if (gift.choice) return <section aria-live="polite"><h2>Thank-you gift</h2><p>{{ accept: `We will email your ${amount} gift card to the address that received the invitation.`, donate: `We will arrange your ${amount} donation and send the details to the address that received the invitation.`, decline: 'You chose no gift. Nothing will be sent.' }[gift.choice as string]}</p></section>;
  return (
    <section><h2>Thank-you gift</h2><p>You can take a {amount} gift card, give the amount to charity, or take nothing. This does not depend on your answers. If your employer does not allow gifts, choose “No gift”.</p>
      <p className="error" role="alert">{error}</p>
      <div className="actions wrap"><button className="secondary" onClick={() => choose('accept')}>Gift card</button><button className="secondary" onClick={() => choose('donate')}>Give to charity</button><button className="secondary" onClick={() => choose('decline')}>No gift</button></div></section>
  );
}
function Quote({ q, data, update }: { q: any; data: any; update: (a: any) => void }) {
  const [p, setP] = useState({ words: !!q.words && !q.withdrawn, name: !!q.name, title: !!q.title, company: !!q.company }), [note, setNote] = useState(''), [error, setError] = useState('');
  const box = (k: keyof typeof p, label: string) => <label><input type="checkbox" checked={p[k]} disabled={k !== 'words' && !p.words} onChange={(e) => { setNote(''); setP({ ...p, [k]: e.target.checked }); }} /><span>{label}</span></label>;
  return (
    <section><h2>May we quote you?</h2><blockquote>{q.text}</blockquote><p>Each choice is separate. You can come back to this page later and change it.</p>
      <div className="choices">{box('words', 'Use my words')}{box('name', 'Show my name')}{box('title', 'Show my job title')}{box('company', `Name my company (${data.company})`)}</div>
      <p className="error" role="alert">{error}</p><p role="status">{note}</p>
      <div className="actions"><button className="secondary" onClick={() => api(`${base}/quote`, { body: { questionId: q.questionId, ...p } }).then((a) => { update(a); setNote(p.words ? 'Saved. Thank you.' : 'Saved. We will not quote you.'); }, (e) => setError(e.message))}>Save my choice</button></div></section>
  );
}

function Unsubscribe() {
  const [info, setInfo] = useState<any>(), [done, setDone] = useState(false), [error, setError] = useState('');
  useBrand(info?.brand);
  useEffect(() => { api(`/api/unsubscribe/${token}`).then(setInfo, (e) => setError(e.message)); }, []);
  if (!info) return <Frame>{error ? <><h1>This link does not work</h1><p>{error}</p></> : <p role="status">Loading</p>}</Frame>;
  return <Frame brand={info.brand}>{done ? <><Heading>You will not get more survey emails</Heading><p>This covers every survey from {info.brand.companyName}. You can close this page.</p></> : <><h1>Stop survey emails?</h1><p>{info.brand.companyName} will not send surveys to this address again. Other messages about your account are not affected.</p><p className="error" role="alert">{error}</p><div className="actions"><button onClick={() => fetch(`/u/${token}`, { method: 'POST' }).then((r) => (r.ok ? setDone(true) : setError('This did not work. Try again.')), () => setError('This did not work. Try again.'))}>Stop survey emails</button></div></>}</Frame>;
}
createRoot(document.getElementById('root')!).render(<StrictMode>{kind === 'u' ? <Unsubscribe /> : <Survey />}</StrictMode>);
