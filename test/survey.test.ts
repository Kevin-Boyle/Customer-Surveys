import { expect, test } from 'vitest';
import { findProblems, missingRequired, pathFor, checkAnswer, type SurveyDefinition } from '../src/shared/survey.ts';
import { recommendationScore } from '../src/shared/stats.ts';
import { addMonths, instantAt, parseDay, quarterOf, skipWeekend } from '../src/shared/dates.ts';
import { brandProblems } from '../src/shared/color.ts';
import { LEADER_SURVEY, USER_SURVEY } from '../src/server/demo/data.ts';
import { evaluate, type Rule } from '../src/server/engine/eligibility.ts';
import { nextSendTime } from '../src/server/engine/campaigns.ts';

const t = (en: string) => ({ en });
test('the sample surveys have no problems', () => { expect(findProblems(LEADER_SURVEY)).toEqual([]); expect(findProblems(USER_SURVEY)).toEqual([]); });
test('skip rules choose the path', () => {
  expect(pathFor(LEADER_SURVEY, { recommend: 9 })).toEqual(['recommend', 'value', 'goals', 'words']);
  expect(pathFor(LEADER_SURVEY, { recommend: 3 })).toContain('improve_first');
  expect(pathFor(USER_SURVEY, { recommend: 3, how_often: 'never' })).toEqual(['recommend', 'how_often', 'why_not']);
  expect(missingRequired(USER_SURVEY, { recommend: 3, how_often: 'never' })).toEqual([]);
  expect(missingRequired(USER_SURVEY, { recommend: 3, how_often: 'daily' })).toEqual(['ease']);
});
test('the editor finds questions that nobody can reach and jumps back', () => {
  const def: SurveyDefinition = { title: t('x'), thanks: t('x'), questions: [
    { id: 'a', type: 'single', required: true, text: t('a'), options: [{ id: 'y', text: t('y') }, { id: 'n', text: t('n') }], skip: [{ when: { op: 'is', value: 'y' }, to: 'c' }, { when: { op: 'is', value: 'n' }, to: 'end' }] },
    { id: 'b', type: 'short_text', text: t('b') }, { id: 'c', type: 'short_text', text: t('c') }] };
  expect(findProblems(def).map((p) => p.questionId)).toEqual(['b']);
  def.questions[0].required = false;
  expect(findProblems(def)).toEqual([]);
  def.questions[2].skip = [{ when: { op: 'blank' }, to: 'a' }];
  expect(findProblems(def)[0].message).toMatch(/forward/);
});
test('answers must fit the question', () => {
  const nps = LEADER_SURVEY.questions[0], multi = LEADER_SURVEY.questions[3];
  expect(checkAnswer(nps, 11)).toBeNull(); expect(checkAnswer(nps, 3.5)).toBeNull(); expect(checkAnswer(nps, '3')).toBeNull(); expect(checkAnswer(nps, 0)).toBe(0);
  expect(checkAnswer(multi, ['cost', 'cost'])).toEqual(['cost']); expect(checkAnswer(multi, ['bad'])).toBeNull();
});
test('the score matches the example in the plan', () => {
  const v = [...Array(20).fill(10), ...Array(12).fill(8), ...Array(8).fill(3)];
  expect(recommendationScore(v, 10)).toMatchObject({ n: 40, score: 30, margin: 24 });
  expect(recommendationScore(v.slice(0, 9), 10).score).toBeNull();
  expect(recommendationScore(Array(10).fill(10), 10).margin).toBeGreaterThan(0);
});
test('calendar rules', () => {
  expect(parseDay('2026-02-31')).toBeNull(); expect(parseDay('03/14/26')).toBeNull(); expect(parseDay('2028-02-29')).toBe('2028-02-29');
  expect(addMonths('2026-09-30', 5)).toBe('2027-02-28'); expect(quarterOf('2026-10-01')).toBe('2026-Q4'); expect(skipWeekend('2026-12-26')).toBe('2026-12-28');
  expect(instantAt('2026-03-09', 9, 'America/New_York').toISOString()).toBe('2026-03-09T13:00:00.000Z');
  expect(instantAt('2026-01-09', 9, 'Asia/Kolkata').toISOString()).toBe('2026-01-09T03:30:00.000Z');
  expect(nextSendTime(new Date('2026-12-25T23:00:00Z'), 'America/New_York', 9).toISOString()).toBe('2026-12-28T14:00:00.000Z');
});
test('eligibility gives a reason for each result', () => {
  const rule: Rule = { type: 'milestone', dateField: 'first_contract_start', months: 5, windowDays: 30, filters: { status: ['Customer'] } };
  const a = (d: string | null, o = {}) => evaluate(rule, { status: 'Customer', product: null, region: null, lead_id: 'x', dates: { first_contract_start: d }, ...o }, '2026-12-30');
  expect(a('2026-07-30')).toMatchObject({ outcome: 'in', dueOn: '2026-12-30', cohort: '2026-Q4' });
  expect(a('2026-07-31').outcome).toBe('out'); expect(a('2026-06-01').reason).toMatch(/more than 30 days ago/);
  for (const d of [null, '', '2026-02-31', '03/14/26', '1900-01-01', '2099-01-01']) expect(a(d).outcome).toBe('missing');
  expect(a('2026-07-30', { status: null }).outcome).toBe('missing'); expect(a('2026-07-30', { status: 'Former' }).outcome).toBe('out'); expect(a('2026-07-30', { lead_id: null }).outcome).toBe('missing');
});
test('brand colours must be readable', () => {
  expect(brandProblems({ primary: '#1f4f82', onPrimary: '#ffffff', background: '#ffffff', text: '#1d2433' })).toEqual([]);
  expect(brandProblems({ primary: '#ffee00', onPrimary: '#ffffff', background: '#ffffff', text: '#1d2433' }).length).toBe(2);
});
