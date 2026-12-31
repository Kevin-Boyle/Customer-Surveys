import './setup.ts';
import { spawn } from 'node:child_process';
import { expect, test } from 'vitest';
import { asSystem } from '../src/server/db.ts';
import { seed } from '../src/server/demo/seed.ts';
import { moveClock } from '../src/server/clock.ts';
import { approveList, launchApproved, runEligibility } from '../src/server/engine/campaigns.ts';
import { findUnclear, resolveUnclear, sendDue, type CrashPoint } from '../src/server/engine/sender.ts';

const crash = (p: CrashPoint, n: number) => new Promise<string | null>((done, fail) => {
  const c = spawn(process.execPath, ['test/crash-worker.ts', p, String(n)], { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = ''; c.stderr.on('data', (d) => (err += d));
  c.on('exit', (code, signal) => (signal || code === 0 ? done(signal) : fail(new Error(err))));
});

test('60 customers, three messages, the process killed at every step of a send: no copy goes out twice and each unclear message is listed', async () => {
  const s = await seed();
  await asSystem(async (tx) => {
    await tx.rows(`update account set lead_id=$1 where lead_id is null`, [s.users['sam@demo.invalid']]);
    await tx.rows(`update campaign set status='active', approval_mode='whole_list', rule='{"type":"everyone","filters":{}}', policy='{"headsupWaitDays":0,"linkDays":120}' where id=$1`, [s.campaign]);
  });
  expect(await runEligibility(s.campaign)).toMatchObject({ in: 60, started: 60 });
  expect(await approveList(s.users['mara@demo.invalid'], s.campaign, 'Annual list')).toBe(60);
  await launchApproved();
  await moveClock(4 * 864e5); // Every time zone reaches its first sending hour.
  const invited = (await asSystem((tx) => tx.one('select count(*) as n from invitation')))!.n;
  expect(invited).toBeGreaterThan(120);

  // The message did not leave before the claim was saved. After that point the tool cannot know.
  const unclearAfter: Record<CrashPoint, boolean> = { before_claim: false, claimed_not_saved: false, claimed: true, accepted: true, result_not_saved: true, recorded: false };
  let expectedUnclear = 0;
  for (let round = 1; round <= 3; round++) {
    for (const [point, unclear] of Object.entries(unclearAfter) as [CrashPoint, boolean][]) {
      expect(await crash(point, 1 + round * 2), point).toBe('SIGKILL');
      await findUnclear(0);
      if (unclear) expectedUnclear++;
      expect((await asSystem((tx) => tx.one(`select count(*) as n from send where status='unknown'`)))!.n, point).toBe(expectedUnclear);
    }
    await sendDue({ limit: 1000 });
    await moveClock(9 * 864e5);
  }
  await sendDue({ limit: 1000 });

  const r = (await asSystem((tx) => tx.one(`select (select count(*) from (select send_id from captured_mail where send_id is not null group by send_id having count(*)>1) d) as copies,
    (select count(*) from (select i.person_id, s.step from send s join invitation i on i.id=s.invitation_id group by 1,2 having count(*)>1) d) as repeated,
    (select count(*) from send where status in ('scheduled','sending')) as unfinished, (select count(*) from send where status='unknown') as unknown,
    (select count(*) from send where status='sent') as sent, (select count(*) from captured_mail where send_id is not null) as mails,
    (select count(*) from notice where unique_key like 'unknown:%') as listed`)))!;
  expect(r).toMatchObject({ copies: 0, repeated: 0, unfinished: 0, unknown: 9, listed: 9 });
  // "claimed" stops before the mail leaves. "accepted" and "result_not_saved" stop after it left.
  expect(r.mails).toBe(r.sent + 6);
  // A person settles each one, and the schedule continues.
  for (const u of await asSystem((tx) => tx.rows(`select s.id, exists(select 1 from captured_mail m where m.send_id=s.id) as left_us from send s where status='unknown'`)))
    await resolveUnclear(s.users['mara@demo.invalid'], u.id, u.left_us ? 'was_sent' : 'send_again');
  for (let k = 0; k < 4; k++) { await sendDue({ limit: 1000 }); await moveClock(9 * 864e5); }
  const end = (await asSystem((tx) => tx.one(`select (select count(*) from captured_mail where send_id is not null) as mails, (select count(distinct send_id) from captured_mail where send_id is not null) as different, (select count(*) from send) as sends, (select count(*) from send where status='sent') as sent`)))!;
  expect(end).toEqual({ mails: invited * 3, different: invited * 3, sends: invited * 3, sent: invited * 3 });
});
