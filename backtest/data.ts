// Hourly regular-session bars from Yahoo's chart endpoint, kept in backtest/cache (not committed).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Bar { min: number; open: number; low: number; close: number }
export type Days = Map<string, Bar[]>;

const CACHE = join(import.meta.dirname, 'cache');
const NY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

async function raw(symbol: string): Promise<any> {
  mkdirSync(CACHE, { recursive: true });
  const file = join(CACHE, `${symbol}-1h.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=730d&interval=1h`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${symbol}: HTTP ${res.status}`);
  const doc = await res.json();
  writeFileSync(file, JSON.stringify(doc));
  return doc;
}

/** Full sessions only: a day with fewer than seven hourly bars (early close, gap) is dropped. */
export async function load(symbol: string): Promise<Days> {
  const r = (await raw(symbol)).chart.result[0];
  const q = r.indicators.quote[0];
  const days: Days = new Map();
  r.timestamp.forEach((t: number, i: number) => {
    if (!(q.open[i] > 0 && q.close[i] > 0 && q.low[i] > 0)) return;
    const p = Object.fromEntries(NY.formatToParts(t * 1000).map((x) => [x.type, x.value]));
    const min = Number(p.hour) * 60 + Number(p.minute);
    if (min < 570 || min >= 960) return;
    const day = `${p.year}-${p.month}-${p.day}`;
    if (!days.has(day)) days.set(day, []);
    days.get(day)!.push({ min, open: q.open[i], low: q.low[i], close: q.close[i] });
  });
  for (const [d, b] of days) if (b.length < 7) days.delete(d);
  return days;
}
