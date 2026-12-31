import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const PHONE = { width: 360, height: 740 };
const as = async (p: Page, name: string) => { await p.goto('/'); await p.getByRole('button', { name: new RegExp(name) }).click(); await expect(p.getByRole('heading', { level: 1 })).toContainText('Hello'); };
/** Checks the WCAG 2.2 A and AA rules that a program can check, and looks for sideways scrolling. */
const check = async (p: Page) => {
  const r = await new AxeBuilder({ page: p as any }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(r.violations.map((v) => `${p.url()} ${v.id}: ${v.nodes.map((n) => n.target).slice(0, 3).join(' | ')}`)).toEqual([]);
  const wide = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(wide, `${p.url()} scrolls sideways`).toBeLessThanOrEqual(1);
};
const surveyLink = async (p: Page, skip = 0) => {
  const list = await (await p.request.get('/api/outbox')).json();
  let seen = 0;
  for (const m of list.filter((x: any) => x.survey)) {
    const mail = await (await p.request.get(`/api/outbox/${m.id}`)).json(), t = /\/s\/([\w-]+)/.exec(mail.html)![1];
    const o = await (await p.request.post(`/api/survey/${t}/open`, { headers: { 'x-customer-surveys': '1' } })).json();
    if (o.survey && !Object.keys(o.answers ?? {}).length && !o.finished && !o.after && seen++ >= skip) return `/s/${t}`;
  }
  throw new Error('No open survey');
};

for (const [size, viewport] of [['desktop', { width: 1280, height: 900 }], ['phone', PHONE]] as const) {
  test.describe(size, () => {
    test.use({ viewport });
    test('staff pages pass the accessibility rules', async ({ page: p }) => {
      const errors: string[] = []; p.on('pageerror', (e) => errors.push(e.message));
      await p.goto('/'); await expect(p.getByRole('heading', { level: 1 })).toBeVisible(); await check(p);
      await as(p, 'Robin');
      const paths = ['/', '/campaigns', '/campaigns/new', '/customers', '/alerts', '/quotes', '/gifts', '/surveys', '/inbox', '/opt-outs', '/history', '/staff', '/connections', '/settings'];
      const api = async (u: string) => (await p.request.get(u)).json();
      const c = (await api('/api/campaigns'))[0].id;
      paths.push(...['report', 'accounts', 'approvals', 'sends', 'preview', 'setup'].map((t) => `/campaigns/${c}?tab=${t}`));
      const waiting = (await api(`/api/campaigns/${c}/approvals`)).find((e: any) => e.status === 'awaiting');
      const alerts = await api('/api/alerts');
      paths.push(`/approvals/${waiting.id}`, `/alerts/${alerts[0].id}`, `/responses/${alerts[0].response_id}`, `/customers/${alerts[0].account_id}`, `/surveys/${(await api('/api/surveys'))[0].versions[0].id}`);
      for (const u of paths) { await p.goto(u); await expect(p.getByRole('heading', { level: 1 })).toBeVisible(); await expect(p.getByText('Loading', { exact: true })).toHaveCount(0); await check(p); }
      expect(errors).toEqual([]);
    });
  });
}

test('an account lead approves a customer with the keyboard', async ({ page: p }) => {
  await as(p, 'Sam');
  const mine = (await (await p.request.get('/api/home')).json()).approvals[0];
  await p.goto(`/approvals/${mine.id}`);
  await p.getByRole('button', { name: 'Hold until a date' }).focus(); await p.keyboard.press('Enter');
  await expect(p.getByRole('dialog')).toBeVisible(); await check(p); await p.keyboard.press('Escape'); await expect(p.getByRole('dialog')).toBeHidden();
  for (const s of await p.getByRole('combobox', { name: /^Role of/ }).all()) if (!(await s.inputValue())) { await s.focus(); await p.keyboard.press('ArrowDown'); }
  const note = p.getByLabel(/^Why is no/); if (await note.count()) await note.fill('This group does not use the product.');
  const go = p.getByRole('button', { name: 'Approve the survey' }); await expect(go).toBeEnabled(); await go.focus(); await p.keyboard.press('Enter');
  await expect(p.getByRole('heading', { name: 'Tell the customer first' })).toBeVisible();
  await p.getByRole('button', { name: 'Phone call' }).click(); await expect(p.getByText('Recorded.')).toBeVisible();
});

test('a customer starts on a phone, stops, comes back and finishes', async ({ browser }) => {
  const staff = await browser.newPage(); await as(staff, 'Mara'); const link = await surveyLink(staff);
  const c = await browser.newContext({ viewport: PHONE }), p = await c.newPage();
  // The first request made this browser the owner of the survey, so move its cookie to the phone.
  await c.addCookies((await staff.context().cookies()).filter((k) => k.name.startsWith('s_')));
  await p.goto(link); await check(p);
  await p.getByRole('button', { name: /start|continue/i }).click();
  await expect(p.locator('fieldset, form').first()).toBeVisible(); await check(p);
  await p.locator('label:has(input[type=radio])').last().click(); await p.getByRole('button', { name: /next/i }).click();
  await p.waitForTimeout(500);
  await p.reload(); const again = p.getByRole('button', { name: /start|continue/i }); if (await again.count()) await again.click();
  await expect(p.locator('fieldset, form').first()).toBeVisible();
  for (let i = 0; i < 12; i++) {
    if (await p.getByText('Thank you.', { exact: false }).count()) break;
    await check(p);
    const radio = p.locator('label:has(input[type=radio])'), text = p.locator('textarea');
    if (await radio.count()) await radio.last().click(); else if (await text.count()) await text.fill('It saves my team two hours every week.');
    await p.getByRole('button', { name: /next|finish|send/i }).first().click(); await p.waitForTimeout(300);
  }
  await expect(p.getByText('Thank you.', { exact: false }).first()).toBeVisible(); await check(p);
  await c.close(); await staff.close();
});

test('an opt-out page changes nothing until the person confirms', async ({ browser }) => {
  const staff = await browser.newPage(); await as(staff, 'Mara');
  const list = (await (await staff.request.get('/api/outbox')).json()).filter((x: any) => x.survey);
  const mail = await (await staff.request.get(`/api/outbox/${list[0].id}`)).json(), t = /\/u\/([\w-]+)/.exec(mail.html)![1];
  const c = await browser.newContext(), p = await c.newPage(), outs = async () => (await (await staff.request.get('/api/opt-outs')).json()).length, before = await outs();
  await p.goto(`/u/${t}`); await check(p); expect(await outs()).toBe(before);
  await p.getByRole('button').first().click(); await expect.poll(outs).toBe(before + 1);
  await staff.close(); await c.close();
});
