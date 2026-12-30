import { Link } from 'react-router';
import { api } from '../../api.ts';
import { day, Empty, isWide, Loading, Page, Tag, time, useData, useMe } from '../ui.tsx';

export function Home() {
  const { me, reload } = useMe();
  const { data, error } = useData('/api/home');
  if (!data) return <Page title="Home"><Loading error={error} /></Page>;
  const gifts = me.user.can_approve_gifts ? Number(data.gifts[0]?.n ?? 0) : 0;
  const quiet = !data.approvals.length && !data.headsups.length && !data.alerts.length && !data.unclear.length && !data.fix && !gifts;
  return (
    <Page title={`Hello, ${me.user.name.split(' ')[0]}`} intro={quiet ? 'Nothing is waiting for you.' : 'This is what is waiting for you.'}>
      {(data.unclear.length > 0 || data.fix > 0 || gifts > 0) && isWide(me) && <section className="panel"><h2>Needs a check</h2><ul className="plain-list">
        {data.unclear.length > 0 && <li><Link to={`/campaigns/${data.unclear[0].campaign_id}?tab=sends`}>{data.unclear.length} {data.unclear.length === 1 ? 'message has' : 'messages have'} an unclear or failed result</Link></li>}
        {data.fix > 0 && <li><Link to="/customers">{data.fix} {data.fix === 1 ? 'customer has' : 'customers have'} missing or impossible data</Link></li>}
        {gifts > 0 && <li><Link to="/gifts">{gifts} {gifts === 1 ? 'gift waits' : 'gifts wait'} for review</Link></li>}
      </ul></section>}
      <div className="two">
        <section className="panel"><h2>Unhappy customers</h2>{data.alerts.length ? <ul className="plain-list">{data.alerts.slice(0, 12).map((a: any) => <li key={a.id}><div className="row"><Link to={`/alerts/${a.id}`}>{a.account}</Link><Tag k={a.category} /></div><div className="small muted">{a.escalated_at ? 'Overdue since' : 'Due'} {time(a.due_at)}{a.owner && a.owner !== me.user.name ? `, ${a.owner}` : ''}</div></li>)}</ul> : <Empty>No open alerts.</Empty>}{data.alerts.length > 12 && <p><Link to="/alerts">All {data.alerts.length} open alerts</Link></p>}</section>
        <section className="panel"><h2>Approvals</h2>{data.approvals.length ? <ul className="plain-list">{data.approvals.map((a: any) => <li key={a.id}><Link to={`/approvals/${a.id}`}>{a.account}</Link><div className="small muted">{a.campaign}. Decide by {day(a.decide_by)}.{a.escalation > 0 && ' The account lead did not reply.'}</div></li>)}</ul> : <Empty>No accounts wait for your decision.</Empty>}</section>
        <section className="panel"><h2>Tell the customer first</h2>{data.headsups.length ? <ul className="plain-list">{data.headsups.map((h: any) => <li key={h.id}><Link to={`/approvals/${h.id}`}>{h.account}</Link><div className="small muted">The survey goes out without your note after {day(h.waits_until)}.</div></li>)}</ul> : <Empty>No customers wait for a personal note.</Empty>}</section>
        <section className="panel"><div className="row"><h2>New notices</h2>{me.notices.length > 0 && <button className="link" onClick={() => api('/api/notices/seen', { body: { ids: me.notices.map((n) => n.id) } }).then(reload)}>Mark all as read</button>}</div>{me.notices.length ? <ul className="plain-list">{me.notices.slice(0, 10).map((n) => <li key={n.id}><Link to={n.path}>{n.title}</Link><div className="small muted">{time(n.created_at)}</div></li>)}</ul> : <Empty>No new notices.</Empty>}</section>
      </div>
    </Page>
  );
}
