import { useEffect, useId, useRef, useState } from 'react';
import './runner.css';
import { isBlank, LIMITS, pathFor, say, SCALE, type AnswerValue, type Answers, type Question, type SurveyDefinition } from '../../shared/survey.ts';

type Props = { survey: SurveyDefinition; start: Answers; save: (id: string, value: AnswerValue | null) => Promise<void>; submit: (answers: Answers) => Promise<void> };

/** Shows one question at a time. The survey page and the editor preview both use it. */
export function Runner({ survey, start, save, submit }: Props) {
  const [answers, setAnswers] = useState<Answers>(start);
  const [current, setCurrent] = useState(() => { const p = pathFor(survey, start); return p.find((id) => isBlank(start[id])) ?? p[p.length - 1]; });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  const dirty = useRef(new Set<string>());

  const path = pathFor(survey, answers);
  const at = Math.max(0, path.indexOf(current));
  const q = survey.questions.find((x) => x.id === path[at])!;
  const last = at === path.length - 1;

  useEffect(() => { if (first.current) first.current = false; else heading.current?.focus(); }, [q.id]);

  const send = async (id: string, value: AnswerValue | undefined) => { await save(id, isBlank(value) ? null : value!); dirty.current.delete(id); };
  const change = (value: AnswerValue, now: boolean) => {
    setAnswers((a) => ({ ...a, [q.id]: value })); setError('');
    dirty.current.add(q.id);
    if (now) send(q.id, value).catch((e) => setError(e.message));
  };
  const leave = async () => { if (dirty.current.has(q.id)) await send(q.id, answers[q.id]); };
  const go = async (move: 1 | -1) => {
    if (move === 1 && q.required && isBlank(answers[q.id])) { setError('Answer this question to continue.'); return; }
    setBusy(true); setError('');
    try {
      await leave();
      if (move === 1 && last) await submit(answers);
      else setCurrent(path[at + move]);
    } catch (e: any) {
      setError(e.message);
      if (e.data?.missing?.length) setCurrent(e.data.missing[0]);
    } finally { setBusy(false); }
  };

  const errorId = useId(), labelId = useId();
  return (
    <form className="question" onSubmit={(e) => { e.preventDefault(); void go(1); }} noValidate>
      <p className="progress">Question {at + 1}<progress max={survey.questions.length} value={survey.questions.indexOf(q) + 1} aria-label="Progress through the survey" /></p>
      <h1 id={labelId} ref={heading} tabIndex={-1}>{say(q.text)}{q.required ? null : <span className="optional"> (optional)</span>}</h1>
      <Field key={q.id} q={q} value={answers[q.id]} onChange={change} onBlur={() => void leave().catch((e) => setError(e.message))} labelledBy={labelId} describedBy={error ? errorId : undefined} />
      <p className="error" id={errorId} role="alert">{error}</p>
      <div className="actions">
        {at > 0 && <button type="button" className="secondary" onClick={() => void go(-1)} disabled={busy}>Back</button>}
        <button type="submit" disabled={busy}>{last ? 'Send answers' : 'Next'}</button>
      </div>
    </form>
  );
}

function Field({ q, value, onChange, onBlur, labelledBy, describedBy }: { q: Question; value: AnswerValue | undefined; onChange: (v: AnswerValue, now: boolean) => void; onBlur: () => void; labelledBy: string; describedBy?: string }) {
  const name = useId();
  const range = SCALE[q.type];
  if (range) {
    const numbers = Array.from({ length: range[1] - range[0] + 1 }, (_, i) => range[0] + i);
    const ends = q.lowLabel && q.highLabel;
    return (
      <div role="radiogroup" aria-labelledby={labelledBy} aria-describedby={describedBy} aria-required={q.required}>
        <div className={`scale n${numbers.length}`}>
          {numbers.map((n) => (
            <label key={n}><input type="radio" name={name} checked={value === n} onChange={() => onChange(n, true)} aria-label={n === range[0] && ends ? `${n}, ${say(q.lowLabel)}` : n === range[1] && ends ? `${n}, ${say(q.highLabel)}` : String(n)} /><span aria-hidden="true">{n}</span></label>
          ))}
        </div>
        {ends && <div className="ends" aria-hidden="true"><span>{range[0]} = {say(q.lowLabel)}</span><span>{range[1]} = {say(q.highLabel)}</span></div>}
      </div>
    );
  }
  if (q.type === 'single' || q.type === 'multiple') {
    const many = q.type === 'multiple', chosen = many ? ((value as string[]) ?? []) : value;
    return (
      <div role={many ? 'group' : 'radiogroup'} aria-labelledby={labelledBy} aria-describedby={describedBy} className="choices">
        {many && <p className="hint">Choose all that apply.</p>}
        {q.options!.map((o) => {
          const on = many ? (chosen as string[]).includes(o.id) : chosen === o.id;
          return <label key={o.id}><input type={many ? 'checkbox' : 'radio'} name={name} checked={on} onChange={() => onChange(many ? (on ? (chosen as string[]).filter((x) => x !== o.id) : [...(chosen as string[]), o.id]) : o.id, true)} /><span>{say(o.text)}</span></label>;
        })}
      </div>
    );
  }
  const common = { value: (value as string) ?? '', maxLength: LIMITS[q.type as 'short_text' | 'long_text'], onBlur, 'aria-labelledby': labelledBy, 'aria-describedby': describedBy };
  return q.type === 'short_text' ? <input type="text" {...common} onChange={(e) => onChange(e.target.value, false)} /> : <textarea rows={6} {...common} onChange={(e) => onChange(e.target.value, false)} />;
}
