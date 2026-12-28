// The race's sessions in New York time. Only these days trade; every other day is closed to the bot.

const NY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const TOKYO = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'medium' });

export const RACE_FROM = '2026-12-23T04:13:00Z';
export const RACE_TO = '2026-12-30T22:13:00Z';

const OPEN = 9 * 60 + 30;
const CLOSE = 16 * 60;
const HOLIDAYS = new Set(['2026-12-25', '2027-01-01']);
const EARLY = new Map([['2026-12-24', 13 * 60]]);
const RACE_DAYS = new Set(['2026-12-23', '2026-12-24', '2026-12-28', '2026-12-29', '2026-12-30']);

export interface NyTime { day: string; min: number; clock: string }
export interface Session { open: number; close: number }

export function nyTime(ms: number): NyTime {
  const p = Object.fromEntries(NY.formatToParts(ms).map((x) => [x.type, x.value]));
  return {
    day: `${p.year}-${p.month}-${p.day}`,
    min: Number(p.hour) * 60 + Number(p.minute) + Number(p.second) / 60,
    clock: `${p.hour}:${p.minute}:${p.second}`,
  };
}

export function tokyoTime(ms: number): string {
  return TOKYO.format(ms);
}

/** The regular session of a New York day, or null when the exchange is shut. */
export function sessionOf(day: string): Session | null {
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  if (weekday === 0 || weekday === 6 || HOLIDAYS.has(day)) return null;
  return { open: OPEN, close: EARLY.get(day) ?? CLOSE };
}

/** The session to trade at this instant, or null. */
export function liveSession(t: NyTime): Session | null {
  const s = RACE_DAYS.has(t.day) ? sessionOf(t.day) : null;
  return s && t.min >= s.open && t.min < s.close ? s : null;
}
