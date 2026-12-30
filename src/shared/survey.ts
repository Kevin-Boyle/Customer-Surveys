// Survey rules that the server, the editor and the survey page all use.
export type Text = { en: string } & Record<string, string>;
export type QuestionType = 'single' | 'multiple' | 'nps' | 'scale5' | 'scale10' | 'short_text' | 'long_text';
export type AnswerValue = string | string[] | number;
export type SkipRule = { when: { op: 'is' | 'is_not' | 'includes' | 'at_most' | 'at_least' | 'blank'; value?: string | number }; to: string };
export type Question = {
  id: string; type: QuestionType; text: Text; required?: boolean;
  options?: { id: string; text: Text }[];
  lowLabel?: Text; highLabel?: Text;
  skip?: SkipRule[];
  alertAtOrBelow?: number;
  quotable?: boolean;
};
export type SurveyDefinition = { title: Text; intro?: Text; thanks: Text; questions: Question[] };
export type Answers = Record<string, AnswerValue | undefined>;

export const SCALE: Partial<Record<QuestionType, [number, number]>> = { nps: [0, 10], scale5: [1, 5], scale10: [1, 10] };
export const END = 'end';
export const LIMITS = { short_text: 300, long_text: 5000 };
export const say = (t: Text | undefined, lang = 'en') => (t ? t[lang] || t.en : '');

export function isBlank(v: AnswerValue | undefined | null) {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
}

export function checkAnswer(q: Question, v: unknown): AnswerValue | null {
  const ids = new Set(q.options?.map((o) => o.id));
  const range = SCALE[q.type];
  if (range) return typeof v === 'number' && Number.isInteger(v) && v >= range[0] && v <= range[1] ? v : null;
  if (q.type === 'single') return typeof v === 'string' && ids.has(v) ? v : null;
  if (q.type === 'multiple') {
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && ids.has(x))) return null;
    return [...new Set(v as string[])];
  }
  if (typeof v !== 'string') return null;
  return v.length <= LIMITS[q.type as 'short_text' | 'long_text'] ? v : null;
}

function matches(rule: SkipRule, v: AnswerValue | undefined) {
  const { op, value } = rule.when;
  if (op === 'blank') return isBlank(v);
  if (isBlank(v)) return false;
  switch (op) {
    case 'is': return v === value;
    case 'is_not': return v !== value;
    case 'includes': return Array.isArray(v) && v.includes(value as string);
    case 'at_most': return typeof v === 'number' && v <= Number(value);
    case 'at_least': return typeof v === 'number' && v >= Number(value);
  }
}

export function nextId(def: SurveyDefinition, index: number, v: AnswerValue | undefined): string {
  const q = def.questions[index];
  const rule = q.skip?.find((r) => matches(r, v));
  return rule ? rule.to : (def.questions[index + 1]?.id ?? END);
}

/** The questions that these answers lead to, in order. */
export function pathFor(def: SurveyDefinition, answers: Answers): string[] {
  const at = new Map(def.questions.map((q, i) => [q.id, i]));
  const path: string[] = [];
  let i = 0;
  while (i < def.questions.length) {
    const q = def.questions[i];
    path.push(q.id);
    const next = nextId(def, i, answers[q.id]);
    if (next === END) break;
    const n = at.get(next);
    // A published survey cannot jump back. This stops a loop in a draft.
    if (n === undefined || n <= i) break;
    i = n;
  }
  return path;
}

export function missingRequired(def: SurveyDefinition, answers: Answers): string[] {
  const path = new Set(pathFor(def, answers));
  return def.questions.filter((q) => q.required && path.has(q.id) && isBlank(answers[q.id])).map((q) => q.id);
}

/** All answers that can cause a different jump. Each rule reads only its own question, so this covers every route. */
function sampleAnswers(q: Question): (AnswerValue | undefined)[] {
  const out: (AnswerValue | undefined)[] = q.required ? [] : [undefined];
  const range = SCALE[q.type];
  if (range) for (let n = range[0]; n <= range[1]; n++) out.push(n);
  else if (q.type === 'single') out.push(...(q.options ?? []).map((o) => o.id));
  else if (q.type === 'multiple') {
    // Only options that a rule names can change the route. At least one other option can stand for the rest.
    const named = [...new Set((q.skip ?? []).map((r) => r.when.value).filter((x): x is string => typeof x === 'string'))];
    const other = q.options?.find((o) => !named.includes(o.id))?.id;
    for (let mask = 0; mask < 1 << Math.min(named.length, 12); mask++) {
      const set = named.filter((_, i) => mask & (1 << i));
      if (set.length) out.push(set);
      if (other) out.push([...set, other]);
    }
  } else out.push('text');
  return out;
}

export type Problem = { questionId?: string; message: string };

export function findProblems(def: SurveyDefinition): Problem[] {
  const problems: Problem[] = [];
  const qs = def.questions;
  if (!qs.length) return [{ message: 'Add at least one question.' }];
  if (qs.length > 60) problems.push({ message: 'A survey can have at most 60 questions.' });
  const at = new Map<string, number>();
  qs.forEach((q, i) => {
    if (at.has(q.id)) problems.push({ questionId: q.id, message: 'Two questions have the same ID.' });
    if (!/^[a-z0-9_]{1,40}$/.test(q.id) || q.id === END) problems.push({ questionId: q.id, message: 'The question ID can use only small letters, numbers and underscores.' });
    at.set(q.id, i);
    if (!say(q.text).trim()) problems.push({ questionId: q.id, message: 'The question has no text.' });
    if (q.type === 'single' || q.type === 'multiple') {
      if ((q.options?.length ?? 0) < 2) problems.push({ questionId: q.id, message: 'Add at least two choices.' });
      if (new Set(q.options?.map((o) => o.id)).size !== q.options?.length) problems.push({ questionId: q.id, message: 'Two choices have the same ID.' });
      if (q.options?.some((o) => !say(o.text).trim())) problems.push({ questionId: q.id, message: 'A choice has no text.' });
    }
  });
  if (problems.length) return problems;
  qs.forEach((q, i) => {
    for (const r of q.skip ?? []) {
      if (r.to === END) continue;
      const n = at.get(r.to);
      if (n === undefined) problems.push({ questionId: q.id, message: 'A skip rule points to a question that does not exist.' });
      else if (n <= i) problems.push({ questionId: q.id, message: 'A skip rule can only jump forward.' });
      if (r.when.op === 'includes' && !q.options?.some((o) => o.id === r.when.value)) problems.push({ questionId: q.id, message: 'A skip rule names a choice that does not exist.' });
      if ((r.when.op === 'is' || r.when.op === 'is_not') && q.type === 'single' && !q.options?.some((o) => o.id === r.when.value)) problems.push({ questionId: q.id, message: 'A skip rule names a choice that does not exist.' });
    }
  });
  if (problems.length) return problems;
  const reached = new Set<number>([0]);
  for (let i = 0; i < qs.length; i++) {
    if (!reached.has(i)) continue;
    for (const v of sampleAnswers(qs[i])) {
      const next = nextId(def, i, v);
      if (next !== END) reached.add(at.get(next)!);
    }
  }
  qs.forEach((q, i) => { if (!reached.has(i)) problems.push({ questionId: q.id, message: 'Nobody can reach this question. Change the skip rules before it.' }); });
  return problems;
}
