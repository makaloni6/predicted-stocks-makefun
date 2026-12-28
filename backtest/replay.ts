// Runs the real bot code through recent real sessions, 5-minute bars, against the simulated venue.
// The dates are mapped onto the race's three remaining sessions; no order leaves this machine.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Api } from '../src/api.ts';
import { Bot } from '../src/bot.ts';
import { nyTime, sessionOf } from '../src/calendar.ts';
import { Sim } from '../src/sim.ts';
import { DEFAULTS } from '../src/strategy.ts';

const AS = ['2026-12-28', '2026-12-29', '2026-12-30'];
const path = new Map<string, Map<string, [number, number][]>>();
for (const s of Object.keys(DEFAULTS.weights)) {
  const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${s}?range=1mo&interval=5m`, { headers: { 'user-agent': 'Mozilla/5.0' } });
  const r = ((await res.json()) as any).chart.result[0];
  const days = new Map<string, [number, number][]>();
  r.timestamp.forEach((t: number, i: number) => {
    const at = nyTime(t * 1000);
    const close = r.indicators.quote[0].close[i];
    if (at.min < 570 || at.min >= 960 || !close) return;
    if (!days.has(at.day)) days.set(at.day, []);
    days.get(at.day)!.push([at.min + 5, close]);
  });
  path.set(s, days);
}
const real = [...path.values()][0];
const days = [...real.keys()].filter((d) => sessionOf(d) && real.get(d)!.length > 70).slice(-3);
let clock = Date.parse(`${AS[0]}T09:20:00-05:00`);
const sim = new Sim(() => clock);
const move = () => {
  const t = nyTime(clock);
  const day = days[AS.indexOf(t.day)];
  for (const [s, d] of path) {
    const bars = d.get(day ?? days[0])!;
    const last = bars.filter(([m]) => m <= t.min).at(-1) ?? bars[0];
    if (sim.px.get(s) !== last[1]) sim.setPrice(s, last[1]);
  }
};
move();
const bot = new Bot({
  api: new Api({ key: 'none', fetchFn: sim.fetch }), config: DEFAULTS, handle: 'replay', agentId: sim.agentId, commit8: '00000000',
  stateFile: join(mkdtempSync(join(tmpdir(), 'replay-')), 'state.json'), now: () => clock,
  prices: async (symbol) => ({ symbol, price: sim.px.get(symbol)!, at: clock }),
  sleep: async (ms) => { clock += ms; move(); },
  log: (l) => { if (!l.startsWith('holding')) console.log(`${days[AS.indexOf(nyTime(clock).day)] ?? ''} ${nyTime(clock).clock}  ${l}`); },
});
await bot.start();
await bot.run(() => clock > Date.parse(`${AS[2]}T17:00:00-05:00`));
console.log(`end: ${sim.equity().toFixed(2)}, ${sim.fills} fills, ${sim.orders.length} orders, holdings ${sim.pos.size}`);
