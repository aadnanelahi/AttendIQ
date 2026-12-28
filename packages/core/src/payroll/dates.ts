/** Calendar helpers working on plain YYYY-MM-DD strings, so results never depend on a server timezone. */
const DAY_MS = 86_400_000;

export function toUtcMs(date: string): number {
  const ms = Date.parse(`${date}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(ms)) throw new Error(`Invalid date "${date}"`);
  return ms;
}

export function addDays(date: string, days: number): string {
  return new Date(toUtcMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Inclusive number of days between two dates; 0 when the range is empty. */
export function daysInclusive(from: string, to: string): number {
  return Math.max(0, Math.round((toUtcMs(to) - toUtcMs(from)) / DAY_MS) + 1);
}

export function eachDate(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** First and last day of a month given as YYYY-MM. */
export function monthRange(month: string): { start: string; end: string } {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!match) throw new Error(`Invalid month "${month}", expected YYYY-MM`);
  const last = new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate();
  return { start: `${month}-01`, end: `${month}-${String(last).padStart(2, '0')}` };
}

/** Rounds to 2 decimals, half away from zero, correcting binary float noise (1.005 -> 1.01). */
export function money(n: number): number {
  const r = Math.round((Math.abs(n) + Number.EPSILON) * 100 + 1e-7) / 100;
  return n < 0 && r !== 0 ? -r : r;
}

export function sumMoney(values: number[]): number {
  return money(values.reduce((s, v) => s + v, 0));
}
