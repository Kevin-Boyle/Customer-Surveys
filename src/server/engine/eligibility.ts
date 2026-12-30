import { addDays, addMonths, parseDay, quarterOf, type Day } from '../../shared/dates.ts';

export type Filters = { status?: string[]; product?: string[]; region?: string[] };
export type Rule =
  | { type: 'milestone'; dateField: 'first_contract_start' | 'latest_contract_start'; months: number; windowDays: number; filters: Filters }
  | { type: 'everyone'; filters: Filters };
export type AccountFacts = { status: string | null; product: string | null; region: string | null; dates: Record<string, string | null>; lead_id: string | null; removed_at?: Date | string | null };
export type Result = { outcome: 'in' | 'out' | 'missing'; reason: string; used: Record<string, unknown>; dueOn: Day | null; cohort: string | null };

export const DATE_LABEL = { first_contract_start: 'first contract start', latest_contract_start: 'latest contract start' };

/** Gives the first filter that the account does not pass, or null. */
export function filterMiss(filters: Filters, a: AccountFacts): { field: string; missing: boolean; value: string | null } | null {
  if (a.removed_at) return { field: 'source', missing: false, value: 'removed' };
  for (const f of ['status', 'product', 'region'] as const) {
    const allowed = filters[f];
    if (!allowed?.length) continue;
    const v = a[f]?.trim();
    if (!v) return { field: f, missing: true, value: null };
    if (!allowed.some((x) => x.toLowerCase() === v.toLowerCase())) return { field: f, missing: false, value: v };
  }
  return null;
}

export function evaluate(rule: Rule, a: AccountFacts, today: Day): Result {
  const used: Record<string, unknown> = { today, status: a.status, product: a.product, region: a.region };
  const give = (outcome: Result['outcome'], reason: string, dueOn: Day | null = null): Result =>
    ({ outcome, reason, used, dueOn, cohort: outcome === 'in' ? quarterOf(dueOn ?? today) : null });
  if (a.removed_at) return give('out', 'The account is no longer in Salesforce.');
  const miss = filterMiss(rule.filters, a);
  if (miss && !miss.missing) return give('out', `The ${miss.field} is ${miss.value}, which this campaign does not include.`);
  if (miss) return give('missing', `The ${miss.field} is blank.`);
  if (rule.type === 'milestone') {
    const label = DATE_LABEL[rule.dateField];
    const raw = a.dates[rule.dateField] ?? null;
    used[rule.dateField] = raw;
    if (!raw?.trim()) return give('missing', `The ${label} date is blank.`);
    const day = parseDay(raw);
    if (!day) return give('missing', `The ${label} date “${raw.slice(0, 40)}” is not a real date in the form YYYY-MM-DD.`);
    if (day < '1990-01-01') return give('missing', `The ${label} date ${day} is too old to be correct.`);
    if (day > addMonths(today, 24)) return give('missing', `The ${label} date ${day} is more than two years in the future.`);
    const due = addMonths(day, rule.months);
    if (due > today) return give('out', `Reaches ${rule.months} months on ${due}.`, due);
    if (addDays(due, rule.windowDays) < today) return give('out', `Reached ${rule.months} months on ${due}, more than ${rule.windowDays} days ago.`, due);
    if (!a.lead_id) return give('missing', 'No account lead is named.', due);
    return give('in', `Reached ${rule.months} months on ${due}. The ${label} date is ${day}.`, due);
  }
  if (!a.lead_id) return give('missing', 'No account lead is named.');
  return give('in', 'The campaign includes every customer that passes the filters.');
}
