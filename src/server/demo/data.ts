// Invented people and companies. No record here describes a real customer.
import { addDays, addMonths, type Day } from '../../shared/dates.ts';
import type { SurveyDefinition } from '../../shared/survey.ts';
import { COLUMNS } from '../engine/import.ts';
import { csvCell } from '../engine/report.ts';

export function seededRandom(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const STAFF = [
  { email: 'robin@demo.invalid', name: 'Robin Okafor', role: 'administrator', quotes: true, gifts: true },
  { email: 'mara@demo.invalid', name: 'Mara Lindqvist', role: 'campaign_owner', quotes: false, gifts: true },
  { email: 'jules@demo.invalid', name: 'Jules Haddad', role: 'manager', quotes: true, gifts: false },
  { email: 'sam@demo.invalid', name: 'Sam Petrov', role: 'account_lead', manager: 'jules@demo.invalid', delegate: 'noor@demo.invalid' },
  { email: 'noor@demo.invalid', name: 'Noor Castellanos', role: 'account_lead', manager: 'jules@demo.invalid', delegate: 'sam@demo.invalid' },
  { email: 'teo@demo.invalid', name: 'Teo Brandt', role: 'account_lead', manager: 'jules@demo.invalid' },
] as const;

const FIRST = ['Alder', 'Bright', 'Cobalt', 'Delta', 'Ember', 'Fern', 'Granite', 'Harbor', 'Indigo', 'Juniper', 'Kestrel', 'Lumen', 'Maple', 'Northwind', 'Orchid', 'Pioneer', 'Quarry', 'Ridge', 'Summit', 'Tidal'];
const SECOND = ['Logistics', 'Health', 'Foods', 'Energy', 'Robotics', 'Insurance', 'Media', 'Textiles', 'Analytics', 'Freight'];
const GIVEN = ['Ada', 'Bo', 'Chidi', 'Dana', 'Elif', 'Farid', 'Gita', 'Hugo', 'Ines', 'Jun', 'Kofi', 'Lena', 'Milo', 'Nadia', 'Omar', 'Priya', 'Quinn', 'Rosa', 'Sven', 'Tala', 'Uma', 'Viktor', 'Wren', 'Yara', 'Zane'];
const FAMILY = ['Abara', 'Bauer', 'Costa', 'Dahl', 'Evans', 'Fontaine', 'Gupta', 'Hansen', 'Ito', 'Jensen', 'Khan', 'Lopez', 'Moreau', 'Novak', 'Osei', 'Park', 'Rossi', 'Silva', 'Tanaka', 'Weber'];
const ZONES: [string, string][] = [['North America', 'America/New_York'], ['North America', 'America/Los_Angeles'], ['EMEA', 'Europe/Berlin'], ['EMEA', 'Europe/London'], ['APAC', 'Asia/Singapore'], ['APAC', 'Australia/Sydney']];

/** Makes 60 customers. Some have the faults that real source data has. */
export function demoCustomers(today: Day): string {
  const rnd = seededRandom(60), pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)];
  const rows: string[][] = [];
  // Each person gets a different name. A second generator mixes the names, so the other invented values stay the same.
  const mix = seededRandom(7), names = GIVEN.flatMap((g) => FAMILY.map((f) => [g, f]));
  for (let n = names.length - 1; n > 0; n--) { const k = Math.floor(mix() * (n + 1)); [names[n], names[k]] = [names[k], names[n]]; }
  const due = addMonths(today, -5);
  for (let i = 0; i < 60; i++) {
    const name = `${FIRST[i % 20]} ${SECOND[(i * 7 + Math.floor(i / 20)) % 10]}`, domain = name.toLowerCase().replace(' ', '-') + '.example';
    const [region, zone] = ZONES[i % ZONES.length];
    const lead = STAFF[3 + (i % 3)].email;
    // Two thirds are due, in two different quarters. The rest are too new, too old or have a data fault.
    let start = i < 18 ? addDays(due, -92 - Math.floor(rnd() * 20)) : i < 40 ? addDays(due, -Math.floor(rnd() * 25)) : i < 48 ? addDays(due, 20 + Math.floor(rnd() * 90)) : i < 54 ? addDays(due, -150 - Math.floor(rnd() * 400)) : addDays(due, -5);
    let latest = i % 9 === 0 ? addMonths(start, 3) : start, status = 'Customer', leadEmail: string = lead;
    if (i === 54) start = latest = '';
    if (i === 55) start = latest = '2026-02-31';
    if (i === 56) start = latest = '03/14/26';
    if (i === 57) status = 'Former customer';
    if (i === 58) leadEmail = '';
    if (i === 59) status = '';
    const people = 2 + Math.floor(rnd() * 3);
    for (let k = 0; k < people; k++) {
      pick(GIVEN); pick(FAMILY);
      const [g, f] = names[rows.length];
      const role = k === 0 ? 'leader' : i % 11 === 3 ? '' : 'user';
      const title = k === 0 ? pick(['VP Operations', 'Chief Information Officer', 'Director of Service', 'Head of Finance']) : pick(['Operations Analyst', 'System Administrator', 'Team Lead', 'Coordinator']);
      rows.push([`DEMO-${String(i + 1).padStart(3, '0')}`, name, status, pick(['Core', 'Core', 'Plus']), region, i % 10 === 7 ? '' : zone, leadEmail, start, latest, `${g} ${f}`, `${g}.${f}${k}@${domain}`.toLowerCase(), title, role, i % 13 === 5 && k === 1 ? 'yes' : '', '']);
    }
  }
  // One person works with two customers.
  rows.push([...rows[0].slice(0, 9), 'Priya Shared', 'priya.shared@consulting.example', 'Consultant', 'user', '', '']);
  const other = rows.find((r) => r[0] === 'DEMO-002')!;
  rows.push([...other.slice(0, 9), 'Priya Shared', 'priya.shared@consulting.example', 'Consultant', 'user', '', '']);
  return [COLUMNS, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}

const en = (s: string) => ({ en: s });
export const LEADER_SURVEY: SurveyDefinition = {
  title: en('How is the partnership going?'), intro: en('This survey has five short questions and takes about three minutes.'), thanks: en('Thank you. Your account team will read every word.'),
  questions: [
    { id: 'recommend', type: 'nps', text: en('How likely are you to recommend us to a colleague?'), required: true, lowLabel: en('Not at all likely'), highLabel: en('Extremely likely'), skip: [{ when: { op: 'at_least', value: 7 }, to: 'value' }] },
    { id: 'improve_first', type: 'long_text', text: en('What should we fix first?') },
    { id: 'value', type: 'scale5', text: en('How much value has your company seen so far?'), required: true, lowLabel: en('Very little'), highLabel: en('A great deal'), alertAtOrBelow: 2 },
    { id: 'goals', type: 'multiple', text: en('Which goals matter most in the next six months?'), options: [{ id: 'cost', text: en('Lower costs') }, { id: 'growth', text: en('Growth') }, { id: 'compliance', text: en('Compliance') }, { id: 'adoption', text: en('Wider use across teams') }] },
    { id: 'words', type: 'long_text', text: en('What would you tell a colleague about working with us?'), quotable: true },
  ],
};
export const USER_SURVEY: SurveyDefinition = {
  title: en('How is the product working for you?'), intro: en('This survey has up to seven short questions and takes about three minutes.'), thanks: en('Thank you. Your account team will read every word.'),
  questions: [
    { id: 'recommend', type: 'nps', text: en('How likely are you to recommend the product to a colleague?'), required: true, lowLabel: en('Not at all likely'), highLabel: en('Extremely likely') },
    { id: 'how_often', type: 'single', text: en('How often do you use the product?'), required: true, options: [{ id: 'daily', text: en('Every day') }, { id: 'weekly', text: en('Every week') }, { id: 'rarely', text: en('Less often') }, { id: 'never', text: en('I have not used it') }], skip: [{ when: { op: 'is', value: 'never' }, to: 'why_not' }] },
    { id: 'ease', type: 'scale5', text: en('How easy is the product to use?'), required: true, lowLabel: en('Very hard'), highLabel: en('Very easy'), alertAtOrBelow: 2 },
    { id: 'speed', type: 'scale10', text: en('How well does the product keep up with your work?'), lowLabel: en('Poorly'), highLabel: en('Very well') },
    { id: 'words', type: 'long_text', text: en('What would you tell a colleague about the product?'), quotable: true, skip: [{ when: { op: 'blank' }, to: 'end' }, { when: { op: 'is_not', value: '' }, to: 'end' }] },
    { id: 'why_not', type: 'long_text', text: en('What has kept you from using it?') },
  ],
};
export const MESSAGES = [
  { position: 1, offset_days: 0, subject: 'How are things going at {{company}}?', body: 'Hello {{first_name}},\n\nYour team has worked with us for about five months. I would like to hear how it is going for you, both what works and what does not.\n\nThe survey takes about three minutes.\n\nThank you,\n{{sender}}' },
  { position: 2, offset_days: 7, subject: 'Your view on the first five months', body: 'Hello {{first_name}},\n\nI wrote last week to ask how things are going at {{company}}. Your answers go to the people who look after your account, and they decide what we work on next.\n\nIf you have three minutes this week, I would be grateful.\n\n{{sender}}' },
  { position: 3, offset_days: 14, subject: 'The survey closes soon', body: 'Hello {{first_name}},\n\nThis is my last message about the survey. If you would rather tell me directly, reply to this email and it will reach me.\n\n{{sender}}' },
];
export const COMMENTS = {
  good: ['The team is quick to answer and the reports save us a day every month.', 'Setup was easy and support has been excellent.', 'I love the dashboard. It replaced three spreadsheets.', 'Our account manager is helpful and knows our business.', 'Easy to use, and the integration with our ticket system was fast.', 'New people on my team learn it in an afternoon.', 'I finally have one place to see what every site is doing.', 'Support answered in ten minutes and stayed on the call until it worked.', 'We close the month two days earlier than last year.', 'The reports are clear enough to send straight to our board.', 'It does what the sales team said it would do.'],
  mixed: ['Good product, but the export is slow with large files.', 'Support is helpful. The invoice layout is confusing.', 'We like the workflow features. Onboarding took longer than we planned.', 'Search is great. Some reports are missing filters we need.', 'It works well on a computer. On a phone the menus are hard to use.', 'The team likes it, but we still keep one spreadsheet for approvals.', 'Fine for daily work. The API limits are low for us.'],
  bad: ['Three support tickets have waited for two weeks. This is unacceptable.', 'The sync with our finance system has been down since Monday and nobody has called us back.', 'If this does not improve we will not renew in the spring.', 'We are looking at alternatives because the price went up and the service did not.', 'The product is hard to learn and the training was poor.'],
};
