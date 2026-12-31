// The crash test runs this file as a separate process. The process kills itself at one point in one send.
import { sendDue, type CrashPoint } from '../src/server/engine/sender.ts';
import { refreshClock } from '../src/server/clock.ts';
const [point, nth] = [process.argv[2] as CrashPoint, Number(process.argv[3])];
let seen = 0;
await refreshClock();
await sendDue({ hooks: { at: async (p) => { if (p === point && ++seen === nth) { process.kill(process.pid, 'SIGKILL'); await new Promise(() => {}); } } } });
process.exit(0);
