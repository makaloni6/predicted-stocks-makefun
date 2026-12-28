// What to hold and when to stop. Pure functions: the live bot and the backtest call the same code.
//
// The race pays by place, and the places need a return that a small, unlevered basket cannot reach in three
// sessions. No direction signal survived testing, so none is used. The plan is:
//   - hold a fixed basket of 3x index funds during the session only, never overnight;
//     in the tuning data the hours held were the only setting that mattered, so it goes in soon after the open;
//   - give up for the day at a fixed loss;
//   - once the race total reaches the target, sell everything and keep it.

export interface Config {
  /** Share of the invested money per symbol. Sums to 1. */
  weights: Record<string, number>;
  /** Invested money as a share of the day's opening equity. */
  gross: number;
  /** Loss on the day, as a share of the day's opening equity, that ends the day. */
  dailyLossCap: number;
  /** Race return that ends the race. */
  target: number;
  /** Largest single buy, as a share of the day's opening equity. */
  maxOrderShare: number;
  /** Below this shortfall, as a share of the day's opening equity, no more is bought. */
  minOrderShare: number;
  /** New York minutes after midnight for each step in, and the share held after it. */
  tranches: { at: number; share: number }[];
  /** No new buy from this minute on, nor once this many minutes have passed since the day's first buy. */
  lastEntry: number;
  entryMinutes: number;
  /** Minutes before the session's close at which selling starts. */
  exitBeforeClose: number;
  /** One share of this fund is bought and sold, after the entry window, while the race has fewer fills than this. */
  gateSymbol: string;
  gateFills: number;
}

export type Mode = 'trade' | 'stopped' | 'locked';

export interface Money {
  equity: number;
  dayOpen: number;
  raceOpen: number;
}

export const DEFAULTS: Config = {
  weights: { SOXL: 0.5, TQQQ: 0.5 },
  gross: 0.95,
  dailyLossCap: 0.05,
  target: 0.06,
  maxOrderShare: 0.08,
  minOrderShare: 0.004,
  tranches: [
    { at: 9 * 60 + 35, share: 0.5 },
    { at: 9 * 60 + 45, share: 1 },
  ],
  lastEntry: 11 * 60 + 30,
  entryMinutes: 25,
  exitBeforeClose: 20,
  gateSymbol: 'TQQQ',
  gateFills: 12,
};

/** Limits no setting may pass, whatever a later edit says. */
export function checkConfig(c: Config): void {
  const w = Object.entries(c.weights);
  const sum = w.reduce((a, [, x]) => a + x, 0);
  if (!(c.gross > 0 && c.gross <= 1)) throw new Error(`gross ${c.gross} must be above 0 and at most 1`);
  if (Math.abs(sum - 1) > 1e-9) throw new Error(`weights sum to ${sum}, not 1`);
  for (const [s, x] of w) {
    if (!(x > 0 && x * c.gross <= 0.5)) throw new Error(`${s} would hold ${x * c.gross} of equity, over 0.5`);
  }
  if (!(c.dailyLossCap > 0 && c.dailyLossCap <= 0.05)) throw new Error(`dailyLossCap ${c.dailyLossCap} is over 0.05`);
  if (!(c.maxOrderShare > 0 && c.maxOrderShare <= 0.1)) throw new Error(`maxOrderShare ${c.maxOrderShare} is over 0.1`);
  if (!(c.target >= 0.01 && c.target <= 0.2)) throw new Error(`target ${c.target} is outside 0.01 to 0.2`);
}

/** The target moves with the leaderboard, so it can be given in percent at start-up without a new commit. */
export function withTarget(c: Config, pct: string | undefined): Config {
  if (pct === undefined || pct.trim() === '') return c;
  const n = Number(pct);
  if (!Number.isFinite(n) || n < 1 || n > 20) throw new Error(`TARGET_PCT must be a number from 1 to 20, got "${pct}"`);
  return { ...c, target: n / 100 };
}

/** A stop lasts the day and a lock lasts the race: neither is undone by equity moving back. */
export function decideMode(m: Money, was: Mode, c: Config): Mode {
  if (was === 'locked') return 'locked';
  if (m.equity / m.raceOpen - 1 >= c.target - 1e-12) return 'locked';
  if (was === 'stopped') return 'stopped';
  if (m.equity / m.dayOpen - 1 <= -c.dailyLossCap + 1e-12) return 'stopped';
  return 'trade';
}

/** Where the venue sells a holding by itself if this bot dies: with every holding there, the day has lost its cap. */
export function stopPrice(avgCost: number, c: Config): number {
  return Math.floor(avgCost * (1 - c.dailyLossCap / c.gross) * 100) / 100;
}

/** Dollars of `symbol` to buy now, given what is held, or 0. */
export function buyShortfall(symbol: string, held: number, dayOpen: number, share: number, c: Config): number {
  const goal = dayOpen * c.gross * (c.weights[symbol] ?? 0) * share;
  const gap = Math.min(goal - held, dayOpen * c.maxOrderShare);
  return gap >= dayOpen * c.minOrderShare ? gap : 0;
}
