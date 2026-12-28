// Three-session windows on two years of hourly bars, scored the way the race scores them: two flat days first,
// then three traded days, MPPM at gamma 10 over the five.
//
//   node backtest/run.ts            tune on the older sessions
//   node backtest/run.ts --holdout  the newest 220 sessions, for the shipped settings and the comparisons
import { DEFAULTS, decideMode, type Mode } from '../src/strategy.ts';
import { load, type Days } from './data.ts';

const HOLDOUT = 220;
const SYMBOLS = ['SPY', 'QQQ', 'TQQQ', 'SPXL', 'SOXL', 'TNA'];

export interface Plan {
  name: string;
  weights: Record<string, number>;
  gross: number;
  cap: number;
  target: number;
  /** Hourly bar whose close is the entry; -1 is the 9:30 open. */
  entry: number;
  /** Cost of a round trip, as a share of the traded value. */
  cost: number;
  /** Each holding also has its own resting stop at the venue. */
  legStops: boolean;
}

export function mppm(returns: number[]): number {
  const g = returns.reduce((a, r) => a + (1 + r) ** -9, 0) / returns.length;
  return (252 / -9) * Math.log(g);
}

/** Return of one session. A bar's low is tested against the loss cap before its close is tested against the target. */
function session(data: Map<string, Days>, day: string, p: Plan, equity: number, was: Mode): { r: number; mode: Mode } {
  if (was === 'locked') return { r: 0, mode: 'locked' };
  const legs = Object.entries(p.weights).map(([s, w]) => {
    const bars = data.get(s)!.get(day)!;
    return { w, bars, from: p.entry < 0 ? bars[0].open : bars[p.entry].close };
  });
  // A holding that touches its own resting stop is gone at that price, less 0.3% for selling in a fall.
  const drop = p.cap / Math.max(p.gross, 1e-9);
  const out: (number | null)[] = legs.map(() => null);
  const at = (i: number, k: 'low' | 'close') =>
    legs.reduce((a, l, j) => a + l.w * (out[j] ?? l.bars[i][k] / l.from - 1), 0) * p.gross - p.cost * p.gross;
  const cfg = { ...DEFAULTS, dailyLossCap: p.cap, target: p.target };
  let mode: Mode = 'trade';
  let r = 0;
  for (let i = p.entry + 1; i <= 5; i++) {
    const low = at(i, 'low');
    if (decideMode({ raceOpen: 1, dayOpen: equity, equity: equity * (1 + low) }, 'trade', cfg) === 'stopped') {
      // Sold at the cap, or at the bar's close when that is worse by up to 1%: selling takes time in a fall.
      return { r: -p.cap - Math.min(0.01, Math.max(0.001, -p.cap - at(i, 'close'))), mode: 'stopped' };
    }
    if (p.legStops) legs.forEach((l, j) => { if (l.bars[i].low / l.from - 1 <= -drop) out[j] ??= -drop - 0.003; });
    r = at(i, 'close');
    mode = decideMode({ raceOpen: 1, dayOpen: equity, equity: equity * (1 + r) }, 'trade', cfg);
    if (mode === 'locked') return { r, mode };
  }
  return { r, mode };
}

export function measure(data: Map<string, Days>, days: string[], p: Plan) {
  const out: { score: number; total: number; dd: number; days: number[] }[] = [];
  for (let i = 0; i + 3 <= days.length; i++) {
    let eq = 1, peak = 1, dd = 0;
    let mode: Mode = 'trade';
    const rs = [0, 0];
    for (const d of days.slice(i, i + 3)) {
      const s = session(data, d, p, eq, mode === 'locked' ? 'locked' : 'trade');
      eq *= 1 + s.r; mode = s.mode; rs.push(s.r);
      peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak);
    }
    out.push({ score: mppm(rs), total: eq - 1, dd, days: rs.slice(2) });
  }
  const n = out.length;
  const share = (f: (x: (typeof out)[0]) => boolean) => out.filter(f).length / n;
  const mid = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const day = out.flatMap((x) => x.days).sort((a, b) => a - b);
  return {
    n, up: share((x) => x.score > 0),
    p3: share((x) => x.total >= 0.03), p4: share((x) => x.total >= 0.04), p5: share((x) => x.total >= 0.05), p6: share((x) => x.total >= 0.06),
    score: mid(out.map((x) => x.score)), dd: mid(out.map((x) => x.dd)), worstDd: Math.max(...out.map((x) => x.dd)),
    d5: day[Math.floor(day.length * 0.05)], d50: day[Math.floor(day.length / 2)], d95: day[Math.floor(day.length * 0.95)],
  };
}

const pc = (x: number, d = 0) => (100 * x).toFixed(d).padStart(d ? 6 : 3) + '%';
function line(p: Plan, m: ReturnType<typeof measure>): string {
  // Windows overlap, so a third of them is the honest count.
  const se = Math.sqrt((m.p4 * (1 - m.p4)) / (m.n / 3));
  return `${p.name.padEnd(34)} >0 ${pc(m.up)}  >=3% ${pc(m.p3)}  >=4% ${pc(m.p4)} (se ${pc(se).trim()})  >=5% ${pc(m.p5)}  >=6% ${pc(m.p6)}`
    + `  MPPM ${m.score.toFixed(2).padStart(6)}  maxDD ${pc(m.dd, 1)} worst ${pc(m.worstDd, 1)}  day 5/50/95 ${pc(m.d5, 1)}${pc(m.d50, 1)}${pc(m.d95, 1)}`;
}

const BASKETS: Record<string, Record<string, number>> = {
  'SOXL+TQQQ': { SOXL: 0.5, TQQQ: 0.5 },
  'SOXL+TNA': { SOXL: 0.5, TNA: 0.5 },
  'SOXL+TQQQ+SPXL': { SOXL: 0.5, TQQQ: 0.25, SPXL: 0.25 },
  'SOXL+TQQQ+TNA': { SOXL: 0.5, TQQQ: 0.25, TNA: 0.25 },
  'TQQQ+SPXL': { TQQQ: 0.5, SPXL: 0.5 },
};

if (import.meta.main) {
  const data = new Map(await Promise.all(SYMBOLS.map(async (s) => [s, await load(s)] as const)));
  const all = [...data.get('SPY')!.keys()].filter((d) => SYMBOLS.every((s) => data.get(s)!.has(d))).sort();
  const holdout = process.argv.includes('--holdout');
  const days = holdout ? all.slice(-HOLDOUT) : all.slice(0, -HOLDOUT);
  console.log(`${holdout ? 'HOLDOUT' : 'TUNING'} ${days.length} sessions ${days[0]} to ${days.at(-1)}, of ${all.length}`);
  const base: Plan = {
    name: 'shipped', weights: DEFAULTS.weights, gross: DEFAULTS.gross, cap: DEFAULTS.dailyLossCap,
    target: DEFAULTS.target, entry: -1, cost: 0.001, legStops: true,
  };
  const show = (p: Plan) => console.log(line(p, measure(data, days, p)));
  show({ ...base, name: 'cash', gross: 0, cost: 0 });
  show({ ...base, name: 'SPY, day only', weights: { SPY: 1 }, gross: 1 });
  show({ ...base, name: 'brief: SPY+QQQ 25%, cap 0.35%', weights: { SPY: 0.5, QQQ: 0.5 }, gross: 0.25, cap: 0.0035 });
  show(base);
  show({ ...base, name: 'half exposure', gross: base.gross / 2 });
  show({ ...base, name: 'double exposure (not allowed)', gross: base.gross * 2 });
  show({ ...base, name: 'cost x2', cost: base.cost * 2 });
  show({ ...base, name: 'no resting stops', legStops: false });
  show({ ...base, name: 'entry 10:30 (lower bound)', entry: 0 });
  if (!holdout) {
    console.log('\nbasket');
    for (const [name, weights] of Object.entries(BASKETS)) show({ ...base, name, weights });
    console.log('\nentry');
    for (const [e, name] of [[-1, '9:30 open'], [0, '10:30'], [1, '11:30']] as const) show({ ...base, name, entry: e });
    console.log('\nloss cap x target');
    for (const cap of [0.03, 0.04, 0.05]) for (const target of [0.04, 0.05, 0.06, 0.08]) show({ ...base, name: `cap ${cap} target ${target}`, cap, target });
  }
}
