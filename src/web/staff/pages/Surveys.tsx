import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../../api.ts';
import { findProblems, say, SCALE, type Question, type QuestionType, type SurveyDefinition } from '../../../shared/survey.ts';
import { Area, Check, Dialog, ErrorLine, isWide, Loading, Page, Select, Table, Tag, Text, useAction, useData, useMe, word } from '../ui.tsx';
import { Runner } from '../../survey/Runner.tsx';

export function Surveys() {
  const { me } = useMe(), { data, error } = useData('/api/surveys'), nav = useNavigate(), act = useAction(), [open, setOpen] = useState(false), [f, setF] = useState({ name: '', audience: 'user' });
  return <Page title="Surveys" actions={isWide(me) && <button onClick={() => setOpen(true)}>New survey</button>}>{!data ? <Loading error={error} /> : <Table label="Surveys" head={['Name', 'For', 'Versions']} rows={data.map((s: any) => [s.name, word(s.audience), <span className="buttons">{s.versions.map((v: any) => <Link key={v.id} to={`/surveys/${v.id}`}>Version {v.version}{v.published ? '' : ' (draft)'}</Link>)}</span>])} />}
    <Dialog title="New survey" open={open} onClose={() => setOpen(false)}><Text label="Name" value={f.name} onChange={(name) => setF({ ...f, name })} /><Select label="For" value={f.audience} onChange={(audience) => setF({ ...f, audience })} options={[['leader', 'Leaders'], ['user', 'Users']]} /><ErrorLine>{act.error}</ErrorLine><div className="buttons"><button disabled={!f.name.trim() || act.busy} onClick={() => act.run(async () => nav(`/surveys/${(await api('/api/surveys', { body: f })).versionId}`))}>Create</button><button className="plain" onClick={() => setOpen(false)}>Cancel</button></div></Dialog></Page>;
}

const TYPES: [QuestionType, string][] = [['nps', 'Recommendation score, 0 to 10'], ['scale5', 'Scale, 1 to 5'], ['scale10', 'Scale, 1 to 10'], ['single', 'One choice'], ['multiple', 'Several choices'], ['short_text', 'Short text'], ['long_text', 'Long text']];
/** Lists how earlier answers decide if a question shows. Each skip rule gives one line for its target and one for each question it jumps over. */
function dependencies(def: SurveyDefinition): string[][] {
  const qs = def.questions, notes: string[][] = qs.map(() => []);
  qs.forEach((q, i) => (q.skip ?? []).forEach((r) => {
    const to = r.to === 'end' ? qs.length : qs.findIndex((x) => x.id === r.to);
    if (to <= i) return;
    const v = r.when.value, choice = q.options?.find((o) => o.id === v), shown = choice ? `“${say(choice.text) || 'a choice with no text'}”` : String(v ?? '');
    const when = `the answer to question ${i + 1} ${r.when.op === 'blank' ? 'is blank' : { is: 'is', is_not: 'is not', includes: 'includes', at_most: 'is at most', at_least: 'is at least' }[r.when.op] + ' ' + shown}`;
    for (let j = i + 1; j < to; j++) notes[j].push(`Skipped when ${when}.`);
    if (to < qs.length && to > i + 1) notes[to].push(`People go straight here from question ${i + 1} when ${when}.`);
  }));
  return notes;
}
const free = (used: string[], base: string) => { let n = 1; while (used.includes(base + n)) n++; return base + n; };

export function SurveyEditor() {
  const { id } = useParams(), { me } = useMe(), nav = useNavigate(), { data: v, error, reload } = useData(`/api/survey-versions/${id}`), act = useAction();
  const [def, setDef] = useState<SurveyDefinition | null>(null), [preview, setPreview] = useState(false), [note, setNote] = useState(''), [changed, setChanged] = useState(false);
  useEffect(() => { setDef(v?.definition ?? null); setChanged(false); }, [v]);
  if (!v || !def) return <Page title="Survey"><Loading error={error} /></Page>;
  const wide = isWide(me), locked = !!v.published_at, problems = findProblems(def), depends = dependencies(def);
  const update = (d: SurveyDefinition) => { setDef(d); setNote(''); setChanged(true); };
  const question = (i: number, x: Partial<Question>) => update({ ...def, questions: def.questions.map((q, k) => (k === i ? { ...q, ...x } : q)) });
  const move = (i: number, by: number) => { const q = [...def.questions]; [q[i], q[i + by]] = [q[i + by], q[i]]; update({ ...def, questions: q }); };
  const save = () => act.run(async () => { const r = await api(`/api/survey-versions/${id}`, { method: 'PUT', body: def }); setChanged(false); if (r.versionId !== id) nav(`/surveys/${r.versionId}`); else setNote('Saved.'); });
  return (
    <Page title={v.name} intro={<>{word(v.audience)} survey, version {v.version}. {locked ? 'This version is published and cannot change. If you edit it, your changes become a new version.' : 'This is a draft.'}</>} actions={<><button className="plain" disabled={problems.length > 0} onClick={() => setPreview(true)}>Try it</button>{wide && <button className={locked ? 'plain' : ''} disabled={act.busy || !changed} onClick={save}>{locked ? 'Save as a new version' : 'Save'}</button>}{wide && !locked && <button disabled={act.busy || changed || problems.length > 0} onClick={() => act.run(async () => { await api(`/api/survey-versions/${id}/publish`, { body: {} }); await reload(); })}>Publish</button>}</>}>
      <ErrorLine>{act.error}</ErrorLine><p role="status" className="ok">{note}</p>
      {problems.length > 0 && <section className="panel"><h2>Fix before you publish</h2><ul>{problems.map((p, i) => <li key={i}>{p.questionId && `Question ${def.questions.findIndex((q) => q.id === p.questionId) + 1}: `}{p.message}</li>)}</ul></section>}
      <fieldset disabled={!wide} style={{ margin: 0 }}>
        <section className="panel"><Text label="Title" value={say(def.title)} onChange={(en) => update({ ...def, title: { ...def.title, en } })} /><Text label="Thank-you message" value={say(def.thanks)} onChange={(en) => update({ ...def, thanks: { ...def.thanks, en } })} /></section>
        {def.questions.map((q, i) => <section key={i} className={`q ${problems.some((p) => p.questionId === q.id) ? 'has-problem' : ''} ${depends[i].length ? 'depends' : ''}`} aria-label={`Question ${i + 1}`}>
          <div className="row"><h3>Question {i + 1}</h3><div className="buttons"><button type="button" className="plain" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move question ${i + 1} up`}>Up</button><button type="button" className="plain" disabled={i === def.questions.length - 1} onClick={() => move(i, 1)} aria-label={`Move question ${i + 1} down`}>Down</button><button type="button" className="plain" onClick={() => update({ ...def, questions: def.questions.filter((_, k) => k !== i) })} aria-label={`Delete question ${i + 1}`}>Delete</button></div></div>
          {depends[i].length > 0 && <div className="depends-note"><strong>Depends on an earlier answer</strong><ul>{depends[i].map((d, k) => <li key={k}>{d}</li>)}</ul></div>}
          <Area label="Question text" rows={2} value={say(q.text)} onChange={(en) => question(i, { text: { ...q.text, en } })} />
          <Select label="Type" value={q.type} onChange={(t) => { const type = t as QuestionType, choice = type === 'single' || type === 'multiple'; question(i, { type, skip: undefined, options: choice ? (q.options ?? [{ id: 'a1', text: { en: '' } }, { id: 'a2', text: { en: '' } }]) : undefined, lowLabel: SCALE[type] ? (q.lowLabel ?? { en: '' }) : undefined, highLabel: SCALE[type] ? (q.highLabel ?? { en: '' }) : undefined, alertAtOrBelow: type === 'nps' ? 6 : undefined, quotable: type === 'long_text' ? q.quotable : undefined }); }} options={TYPES} />
          <Check label="An answer is required" checked={!!q.required} onChange={(required) => question(i, { required })} />
          {q.type === 'long_text' && <Check label="Ask if we may quote this answer" checked={!!q.quotable} onChange={(quotable) => question(i, { quotable })} />}
          {SCALE[q.type] && <div className="inline"><Text label="Label for the lowest" value={say(q.lowLabel)} onChange={(en) => question(i, { lowLabel: { en } })} /><Text label="Label for the highest" value={say(q.highLabel)} onChange={(en) => question(i, { highLabel: { en } })} /><Text label="Alert the owner at or below" hint={q.type === 'nps' ? 'The default is 6.' : 'Leave empty for no alert.'} type="number" value={q.alertAtOrBelow ?? (q.type === 'nps' ? 6 : '')} onChange={(n) => question(i, { alertAtOrBelow: n === '' ? undefined : Number(n) })} /></div>}
          {q.options && <fieldset><legend>Choices</legend>{q.options.map((o, k) => <div className="option-row" key={o.id}><input aria-label={`Choice ${k + 1}`} value={say(o.text)} onChange={(e) => question(i, { options: q.options!.map((x) => (x.id === o.id ? { ...x, text: { ...x.text, en: e.target.value } } : x)) })} /><button type="button" className="plain" aria-label={`Remove choice ${k + 1}`} onClick={() => question(i, { options: q.options!.filter((x) => x.id !== o.id) })}>Remove</button></div>)}<button type="button" className="plain" onClick={() => question(i, { options: [...q.options!, { id: free(q.options!.map((x) => x.id), 'a'), text: { en: '' } }] })}>Add a choice</button></fieldset>}
          <Skips q={q} later={def.questions.slice(i + 1)} number={(qid) => def.questions.findIndex((x) => x.id === qid) + 1} change={(skip) => question(i, { skip })} />
        </section>)}
        <button type="button" className="plain" onClick={() => update({ ...def, questions: [...def.questions, { id: free(def.questions.map((q) => q.id), 'q'), type: 'long_text', text: { en: '' } }] })}>Add a question</button>
      </fieldset>
      <Dialog wide title="Try the survey" open={preview} onClose={() => setPreview(false)}><p className="muted">Nothing is saved here.</p><div className="try"><TryIt def={def} /></div><button className="plain" onClick={() => setPreview(false)}>Close</button></Dialog>
    </Page>
  );
}
function TryIt({ def }: { def: SurveyDefinition }) { const [done, setDone] = useState(false); return done ? <p>{say(def.thanks)} <Tag k="finished" /></p> : <Runner survey={def} start={{}} save={async () => {}} submit={async () => setDone(true)} />; }

function Skips({ q, later, number, change }: { q: Question; later: Question[]; number: (id: string) => number; change: (s: Question['skip']) => void }) {
  const rules = q.skip ?? [], scale = !!SCALE[q.type];
  const ops: [string, string][] = scale ? [['at_most', 'is at most'], ['at_least', 'is at least'], ['is', 'is exactly']] : q.type === 'single' ? [['is', 'is'], ['is_not', 'is not']] : q.type === 'multiple' ? [['includes', 'includes']] : [];
  if (!q.required) ops.push(['blank', 'is blank']);
  if (!ops.length) return null;
  const first = ops[0][0], start = () => (scale ? SCALE[q.type]![0] : q.options?.[0]?.id);
  const edit = (i: number, x: any) => change(rules.map((r, k) => (k === i ? { ...r, ...x } : r)));
  return <fieldset><legend>Skip rules</legend><p className="hint">A skip rule sends people to a later question when they give a set answer. The questions it affects show a note.</p>{rules.map((r, i) => <div className="skip-row" key={i}>
    <select aria-label="If the answer" value={r.when.op} onChange={(e) => edit(i, { when: { op: e.target.value, value: e.target.value === 'blank' ? undefined : (r.when.value ?? start()) } })}>{(ops.some(([o]) => o === r.when.op) ? ops : [...ops, [r.when.op, r.when.op === 'is_not' ? 'is filled in' : r.when.op] as [string, string]]).map(([o, l]) => <option key={o} value={o}>If the answer {l}</option>)}</select>
    {r.when.op === 'blank' || (!scale && !q.options) ? <span /> : scale ? <input aria-label="Number" type="number" value={r.when.value ?? ''} onChange={(e) => edit(i, { when: { ...r.when, value: Number(e.target.value) } })} /> : <select aria-label="Choice" value={r.when.value} onChange={(e) => edit(i, { when: { ...r.when, value: e.target.value } })}>{q.options!.map((o, k) => <option key={o.id} value={o.id}>{say(o.text) || `Choice ${k + 1}`}</option>)}</select>}
    <select aria-label="Go to" value={r.to} onChange={(e) => edit(i, { to: e.target.value })}>{later.map((x) => <option key={x.id} value={x.id}>go to {number(x.id)}. {say(x.text).slice(0, 60)}</option>)}{r.to !== 'end' && !later.some((x) => x.id === r.to) && <option value={r.to}>a question that is not after this one</option>}<option value="end">finish the survey</option></select>
    <button type="button" className="plain" onClick={() => change(rules.filter((_, k) => k !== i))}>Remove</button></div>)}
    <button type="button" className="plain" onClick={() => change([...rules, { when: { op: first as any, value: first === 'blank' ? undefined : start() }, to: later[0]?.id ?? 'end' }])}>Add a skip rule</button></fieldset>;
}
