import { useState } from 'react';
import { Link } from 'react-router';
import { Dialog, Empty, Loading, Stat, Table, Tag, Text, useData, word } from '../ui.tsx';

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));
function ScoreStat({ label, s, min }: { label: string; s: any; min: number }) {
  return <Stat label={label} value={s.score === null ? 'Not enough replies' : signed(s.score)} note={s.score === null ? `${s.n} of the ${min} replies needed` : `${s.n} replies, margin of about ${s.margin} points either way`} />;
}

export function Report({ id }: { id: string }) {
  const { data: r, error } = useData(`/api/campaigns/${id}/report`);
  const [theme, setTheme] = useState<any>(null);
  if (!r) return <Loading error={error} />;
  const c = r.coverage;
  return (
    <>
      <section className="panel"><h2>Coverage</h2><dl className="stats">
        <Stat label="Customers due" value={c.eligible} /><Stat label="Approved" value={c.approved} /><Stat label="Waiting" value={c.awaiting} /><Stat label="On hold" value={c.held} /><Stat label="Declined" value={c.declined} />
        <Stat label="People invited" value={c.invited} /><Stat label="Started" value={c.started} /><Stat label="Finished" value={c.finished} note={c.invited ? `${Math.round((100 * c.finished) / c.invited)}% of people invited` : undefined} /></dl>
        <p className="small muted" style={{ marginTop: '0.9rem', marginBottom: 0 }}>{c.missingData > 0 && `${c.missingData} more customers have missing data and are not counted here. `}About {c.viewed} people viewed the page. That number is an estimate, because software can also open links.</p></section>
      <section className="panel"><h2>Recommendation score</h2><p className="muted">The score is the share of people who answered 9 or 10, minus the share who answered 0 to 6. {r.audiences.length > 1 && 'Leaders and users answer different surveys, so they are not combined. '}Several replies from one customer make the true margin wider than the one shown.</p>
        <dl className="stats" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(16rem, 1fr))' }}>{r.audiences.map((k: string) => <ScoreStat key={k} label={`${word(k)}s`} s={r.scores[k]} min={r.minimumReplies} />)}</dl></section>
      <Cohorts r={r} />
      {r.questions.map((v: any) => <section className="panel" key={v.versionId}><h2>{v.title}</h2><p className="muted">{word(v.audience)} survey. {v.replies} replies, {v.partial} of them not finished. Each question counts only the people who answered it.</p>{v.questions.map((q: any) => <Question key={q.id} q={q} user={v.audience === 'user'} min={r.minimumReplies} />)}</section>)}
      <section className="panel"><h2>Themes in the comments</h2>{r.themes.length ? <><p className="muted">{r.reader === 'word list' ? 'The demo groups comments with a simple word list. A real installation can use Claude for this.' : `${r.reader} grouped these comments.`} Open a theme to read the comments behind it.{r.unread > 0 && ` ${r.unread} comments are not read yet.`}</p><ul className="plain-list">{r.themes.map((t: any) => <li key={t.theme} className="row"><button className="link" onClick={() => setTheme(t)}>{t.theme}</button><span>{t.comments.length} {t.comments.length === 1 ? 'comment' : 'comments'}, {t.comments.filter((x: any) => x.sentiment === 'negative').length} negative</span></li>)}</ul></> : <Empty>{r.unread ? `${r.unread} comments are waiting. They are read when Claude is connected.` : 'No comments yet.'}</Empty>}</section>
      <section className="panel"><h2>Decisions by account lead</h2><p className="muted">This shows how often each lead held, declined or removed people. It does not show scores.</p><Table label="Decisions by account lead" head={['Account lead', 'Accounts', 'Holds', 'Of these, poor relationship', 'Declines', 'People removed', 'No reply in time']} rows={r.leads.map((l: any) => [l.lead ?? 'No lead', l.accounts, l.holds, l.poor_relationship_holds, l.declines, l.removals, l.no_reply])} /></section>
      <Dialog title={theme?.theme ?? ''} open={!!theme} onClose={() => setTheme(null)}>{theme?.comments.map((x: any, i: number) => <div key={i}><blockquote>{x.text}</blockquote><p className="small"><Link to={`/responses/${x.responseId}`}>{x.person}, {x.account}</Link>, {word(x.audience).toLowerCase()}</p></div>)}<button className="plain" onClick={() => setTheme(null)}>Close</button></Dialog>
    </>
  );
}

export function AccountsReport({ id }: { id: string }) {
  const { data: r, error } = useData(`/api/campaigns/${id}/report`), [find, setFind] = useState('');
  if (!r) return <Loading error={error} />;
  const list = r.accounts.filter((a: any) => [a.account, a.lead, ...a.people.map((p: any) => p.name)].join(' ').toLowerCase().includes(find.toLowerCase()));
  return (
      <section className="panel"><div className="row"><Text label="Find a customer, person or account lead" type="search" value={find} onChange={setFind} /><a href={`/api/campaigns/${id}/report.csv`}>Download as a spreadsheet file</a></div>
        <Table label="Accounts and replies" head={['Account', 'Person', 'Group', 'Survey', 'Score', 'Follow-up']} rows={list.flatMap((a: any) => a.people.length ? a.people.map((p: any, i: number) => [
          i === 0 ? <><Link to={`/customers/${a.accountId}`}>{a.account}</Link><div className="small muted">Account lead: {a.lead ?? 'none'}. Group {a.cohort}.</div></> : '', <>{p.name}<div className="small muted">{p.title}</div></>, word(p.audience),
          <>{p.responseId && ['finished', 'partial'].includes(p.state) ? <Link to={`/responses/${p.responseId}`}><Tag k={p.state} /></Link> : <Tag k={p.state} />}{p.stopped && p.stopped !== 'finished' && p.state !== 'finished' && <div className="small muted">{word(p.stopped)}</div>}{p.flag && <div className="small">{word(p.flag)}</div>}</>, p.score ?? '',
          p.alerts.map((x: any) => <div key={x.id} className="stacked"><Link to={`/alerts/${x.id}`}>{word(x.category)}: {x.status === 'open' ? 'open' : word(x.outcome).toLowerCase()}</Link></div>)])
          : [[<><Link to={`/customers/${a.accountId}`}>{a.account}</Link><div className="small muted">Account lead: {a.lead ?? 'none'}. Group {a.cohort}.</div></>, '', '', <><Tag k={a.status} />{a.reason && <div className="small muted">{word(a.reason)}</div>}</>, '', '']])} /></section>
  );
}

/** Compares quarters. A line shows the margin, and a quarter with few replies shows no score. */
function Cohorts({ r }: { r: any }) {
  const groups: string[] = r.audiences, shown = r.cohorts.filter((c: any) => groups.some((k) => c.scores[k].score !== null));
  const W = 640, L = 80, R = 60, x = (v: number) => L + ((Math.max(-100, Math.min(100, v)) + 100) / 200) * (W - L - R), rowH = 56, H = shown.length * rowH + 30;
  return (
    <section className="panel"><h2>Quarters compared</h2><p className="muted">Each row is a group of customers who became due in the same calendar quarter.</p>
      {shown.length > 0 && <div className="table" tabIndex={0} role="region" aria-label="Chart of quarters"><p className="legend">{groups.map((k) => <span key={k} style={{ '--c': `var(--${k})` } as any}>{word(k)}s</span>)}</p>
        <svg className="chart" viewBox={`0 0 ${W} ${H}`} style={{ minWidth: '30rem', width: '100%', maxWidth: W }} role="img" aria-label="Recommendation score by quarter with margins. The table below has the same numbers.">
          {[-100, -50, 0, 50, 100].map((v) => <g key={v}><line x1={x(v)} x2={x(v)} y1={4} y2={H - 24} stroke={v === 0 ? '#8a94a1' : '#e3e7eb'} /><text className="soft" x={x(v)} y={H - 6} textAnchor="middle">{signed(v)}</text></g>)}
          {shown.map((c: any, i: number) => <g key={c.cohort}><text x={0} y={i * rowH + 32}>{c.cohort}</text>{groups.map((k, j) => { const s = c.scores[k], y = i * rowH + 18 + j * 20; return s.score === null ? null : <g key={k} style={{ color: `var(--${k})` }}><title>{`${word(k)}s, ${c.cohort}: ${signed(s.score)}, margin ${s.margin}, ${s.n} replies`}</title><rect x={L} y={y - 10} width={W - L} height={20} fill="transparent" /><line x1={x(s.score - s.margin)} x2={x(s.score + s.margin)} y1={y} y2={y} stroke="currentColor" strokeWidth={2} /><circle cx={x(s.score)} cy={y} r={5} fill="currentColor" stroke="#fff" strokeWidth={2} /><text x={W - R + 12} y={y + 4}>{signed(s.score)}</text></g>; })}</g>)}
        </svg></div>}
      <Table label="Quarters compared" head={['Quarter', 'Accounts', 'Held', 'Declined', 'Invited', 'Finished', ...groups.map((k) => `${word(k)} score`)]} rows={r.cohorts.map((c: any) => { const cell = (s: any) => (s.score === null ? `${s.n} replies, too few` : `${signed(s.score)} ± ${s.margin} (${s.n})`); return [c.cohort, c.accounts, c.held, c.declined, c.invited, c.finished, ...groups.map((k) => cell(c.scores[k]))]; })} /></section>
  );
}

function Question({ q, user, min }: { q: any; user: boolean; min: number }) {
  const rows: { text: string; n: number }[] = q.choices ?? q.counts?.map((c: any) => ({ text: String(c.value), n: c.n }));
  const max = Math.max(1, ...(rows ?? []).map((x) => x.n));
  return (
    <div style={{ borderTop: '1px solid var(--line)', paddingTop: '0.9rem', marginTop: '0.9rem' }}><h3>{q.text}</h3>
      <p className="small muted">{q.n} {q.n === 1 ? 'answer' : 'answers'}{q.average && (q.average.mean === null ? `. An average needs ${min}.` : `. Average ${q.average.mean}, margin of about ${q.average.margin}.`)}{q.score && (q.score.score === null ? `. A score needs ${min}.` : `. Score ${signed(q.score.score)}, margin of about ${q.score.margin}.`)}</p>
      {rows && q.n > 0 && <div className="bars">{rows.map((x) => [<span key={x.text + 'l'}>{x.text}</span>, <i key={x.text + 'b'} className={user ? 'user' : ''} style={{ width: `${(100 * x.n) / max}%`, visibility: x.n ? 'visible' : 'hidden' }} title={`${x.text}: ${x.n}`} />, <span key={x.text + 'n'}>{x.n}</span>])}</div>}</div>
  );
}
