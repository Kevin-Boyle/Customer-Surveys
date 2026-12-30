import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation } from 'react-router';
import { api } from '../api.ts';
import { day, ErrorLine, isWide, MeContext, Page, Text, useAction, word, type Me } from './ui.tsx';
import { Home } from './pages/Home.tsx';
import { Approval } from './pages/Approval.tsx';
import { Campaign, CampaignForm, Campaigns } from './pages/Campaigns.tsx';
import { SurveyEditor, Surveys } from './pages/Surveys.tsx';
import { Account, Accounts, OptOuts } from './pages/Accounts.tsx';
import { Alert, Alerts, Gifts, Quotes, ResponsePage } from './pages/FollowUp.tsx';
import { Connections, History, Inbox, Settings, Staff } from './pages/Admin.tsx';
import './staff.css';

function SignIn({ done }: { done: () => void }) {
  const [o, setO] = useState<any>(), { error, busy, run } = useAction(), [f, setF] = useState({ code: '', name: '', email: '' });
  useEffect(() => { document.title = 'Sign in | Customer Surveys'; api('/api/auth/options').then(setO, () => setO({})); }, []);
  const why = new URLSearchParams(location.search).get('signin');
  if (!o) return null;
  const about: Record<string, string> = { campaign_owner: 'Runs the campaign and reads the whole report', account_lead: 'Approves surveys for their own customers', manager: 'Sees the customers of their team', administrator: 'Changes settings and connections' };
  return (
    <main className="signin">
      <h1>Customer Surveys</h1>
      {why && <p className="error" role="alert">{({ unknown: 'Your address is not on the staff list. Ask an administrator to add you.', noemail: 'Your sign-in service did not confirm an email address.' } as any)[why] ?? 'Sign-in did not finish. Try again.'}</p>}
      {o.demo && <><p className="intro">This demo uses an invented company and invented customers. It cannot send real email. Choose a person to see what they see.</p><div className="people-list">{o.users.map((u: any) => <button key={u.id} className="plain" disabled={busy} onClick={() => run(async () => { await api('/api/auth/demo', { body: { id: u.id } }); done(); })}><span>{u.name}, {word(u.role).toLowerCase()}</span><span className="small muted">{about[u.role]}</span></button>)}</div></>}
      {o.sso && <p><a className="button" href={'/auth/start?to=' + encodeURIComponent(location.pathname)}>Sign in with your company account</a></p>}
      {o.setup && !o.sso && <form className="panel" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('/api/auth/setup', { body: f }); done(); }); }}><h2>First sign-in</h2><p>Use the setup code from the installation. It works until company sign-on is active.</p><Text label="Setup code" type="password" autoComplete="off" value={f.code} onChange={(code) => setF({ ...f, code })} /><Text label="Your name" value={f.name} onChange={(name) => setF({ ...f, name })} /><Text label="Your work email" type="email" value={f.email} onChange={(email) => setF({ ...f, email })} /><button disabled={busy}>Sign in</button></form>}
      {!o.demo && !o.sso && !o.setup && <p>Sign-in is not set up. Set SETUP_TOKEN and restart the tool.</p>}
      <ErrorLine>{error}</ErrorLine>
    </main>
  );
}

function DemoBar({ me, reload }: { me: Me; reload: () => void }) {
  const { error, busy, run } = useAction(), [note, setNote] = useState('');
  return (
    <div className="bar">
      <p>Demo with invented data. Today is {day(me.now)} here.{me.nextReset && ` The data resets at ${new Date(me.nextReset).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' })}.`}</p>
      {isWide(me) && <><button className="plain" disabled={busy} onClick={() => run(async () => { setNote('Moving the clock'); await api('/api/demo/clock', { body: { days: 1 } }); setNote('One day passed.'); reload(); })}>Move one day ahead</button>
        <button className="plain" disabled={busy} onClick={() => run(async () => { setNote('Moving the clock'); await api('/api/demo/clock', { body: { days: 7 } }); setNote('One week passed.'); reload(); })}>Move one week ahead</button>
        <button className="plain" disabled={busy} onClick={() => run(async () => { setNote('Customers are answering'); const r = await api('/api/demo/answers', { body: {} }); setNote(r.answered ? `${r.answered} customers answered.` : 'Nobody has an unanswered invitation now.'); reload(); })}>Let some customers answer</button></>}
      <span role="status">{error || note}</span>
    </div>
  );
}

function App() {
  const [me, setMe] = useState<Me | null>(), [version, setVersion] = useState(0), [menu, setMenu] = useState(false);
  const here = useLocation();
  const reload = useCallback(() => { api('/api/me').then((m) => { setMe(m); setVersion((v) => v + 1); }, () => setMe(null)); }, []);
  const refresh = useCallback(() => { api('/api/me').then(setMe, () => setMe(null)); }, []);
  useEffect(reload, [reload]);
  useEffect(() => { setMenu(false); if (me) refresh(); }, [here.pathname]);
  if (me === undefined) return null;
  if (me === null) return <SignIn done={reload} />;
  const wide = isWide(me), admin = me.user.role === 'administrator';
  const links: [string, string, boolean][] = [['/', 'Home', true], ['/campaigns', 'Campaigns', true], ['/customers', 'Customers', true], ['/alerts', 'Alerts', true], ['/quotes', 'Quotes', true], ['/gifts', 'Gifts', true], ['/surveys', 'Surveys', true], ['/inbox', me.demo ? 'Demo inbox' : 'Test inbox', wide], ['/opt-outs', 'Opt-outs', wide], ['/history', 'History', wide], ['/staff', 'Staff', admin], ['/connections', 'Connections', admin], ['/settings', 'Settings', admin]];
  return (
    <MeContext.Provider value={{ me, reload: refresh }}>
      <a className="skip" href="#content">Skip to the page content</a>
      {me.demo && <DemoBar me={me} reload={reload} />}
      {me.testMode && <div className="bar"><p>Test mode is on. Survey emails go only to the addresses on the approved list.</p>{admin && <Link to="/settings">Change this</Link>}</div>}
      <div className="shell">
        <nav className={`side ${menu ? 'open' : ''}`} aria-label="Main">
          <span className="name">Customer Surveys</span>
          <button className="menu-button plain" aria-expanded={menu} onClick={() => setMenu(!menu)}>Menu</button>
          {links.filter((l) => l[2]).map(([to, label]) => <NavLink key={to} to={to} end={to === '/'}>{label}</NavLink>)}
          <div className="who"><p><strong>{me.user.name}</strong><br />{word(me.user.role)}</p><button className="link" onClick={() => api('/api/auth/signout', { body: {} }).then(() => setMe(null))}>{me.demo ? 'Change person' : 'Sign out'}</button></div>
        </nav>
        <main id="content" key={version} tabIndex={-1}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/approvals/:id" element={<Approval />} />
            <Route path="/campaigns" element={<Campaigns />} /><Route path="/campaigns/new" element={<CampaignForm />} /><Route path="/campaigns/:id" element={<Campaign />} /><Route path="/campaigns/:id/edit" element={<CampaignForm />} />
            <Route path="/surveys" element={<Surveys />} /><Route path="/surveys/:id" element={<SurveyEditor />} />
            <Route path="/customers" element={<Accounts />} /><Route path="/customers/:id" element={<Account />} /><Route path="/opt-outs" element={<OptOuts />} />
            <Route path="/alerts" element={<Alerts />} /><Route path="/alerts/:id" element={<Alert />} /><Route path="/responses/:id" element={<ResponsePage />} /><Route path="/quotes" element={<Quotes />} /><Route path="/gifts" element={<Gifts />} />
            <Route path="/inbox" element={<Inbox />} /><Route path="/history" element={<History />} /><Route path="/staff" element={<Staff />} /><Route path="/connections" element={<Connections />} /><Route path="/settings" element={<Settings />} />
            <Route path="*" element={<Page title="Page not found"><Link to="/">Go to the home page</Link></Page>} />
          </Routes>
        </main>
      </div>
    </MeContext.Provider>
  );
}
createRoot(document.getElementById('root')!).render(<StrictMode><BrowserRouter><App /></BrowserRouter></StrictMode>);
