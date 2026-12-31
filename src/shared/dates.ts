export type Day = string; // YYYY-MM-DD

/** Reads a date from source text. Returns null when the text is not a real calendar date. */
export function parseDay(raw: unknown): Day | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/.exec(raw.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
/** Adds calendar months. January 31 plus one month gives the last day of February. */
export function addMonths(day: Day, months: number): Day {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}
export const addDays = (day: Day, n: number): Day => new Date(Date.parse(day + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
export const daysBetween = (a: Day, b: Day) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
export const quarterOf = (day: Day) => `${day.slice(0, 4)}-Q${Math.ceil(+day.slice(5, 7) / 3)}`;

export function validZone(z: string | null | undefined): z is string {
  if (!z) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; }
}
function parts(at: Date, zone: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(at).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: +p.hour, minute: +p.minute, second: +p.second };
}
export const dayIn = (at: Date, zone: string): Day => parts(at, zone).day;
export const hourIn = (at: Date, zone: string) => parts(at, zone).hour;
/** The instant when the clock in a time zone shows this day and hour. */
export function instantAt(day: Day, hour: number, zone: string): Date {
  const target = Date.parse(`${day}T${String(hour).padStart(2, '0')}:00:00Z`);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = parts(new Date(guess), zone);
    const shown = Date.parse(`${p.day}T${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}:${String(p.second).padStart(2, '0')}Z`);
    guess += target - shown;
  }
  return new Date(guess);
}
export function skipWeekend(day: Day): Day {
  const w = new Date(day + 'T00:00:00Z').getUTCDay();
  return w === 6 ? addDays(day, 2) : w === 0 ? addDays(day, 1) : day;
}
