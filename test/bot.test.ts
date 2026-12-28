import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Api } from '../src/api.ts';
import { Bot } from '../src/bot.ts';
import { nyTime } from '../src/calendar.ts';
import { Sim } from '../src/sim.ts';
import { readState } from '../src/state.ts';
import { DEFAULTS } from '../src/strategy.ts';

const at = (day: string, ny: string) => Date.parse(`${day}T${ny}:00-05:00`);

function rig(start: number) {
  const dir = mkdtempSync(join(tmpdir(), 'bot-'));
  const r = {
    clock: start,
    log: [] as string[],
    staleBy: 0,
    sim: null as unknown as Sim,
    path: (_ms: number) => {},
    bot: null as unknown as Bot,
    stateFile: join(dir, 'state.json'),
    async boot() {
      const now = () => r.clock;
      const sleep = async (ms: number) => { r.clock += ms; r.path(r.clock); };
      r.bot = new Bot({
        api: new Api({ key: 'k', fetchFn: r.sim.fetch, sleep }),
        prices: async (symbol) => ({ symbol, price: r.sim.px.get(symbol)!, at: r.clock - r.staleBy }),
        config: DEFAULTS, handle: 'h', agentId: r.sim.agentId, commit8: '0123abcd', stateFile: r.stateFile,
        now, sleep, log: (x) => r.log.push(`${nyTime(r.clock).clock} ${x}`),
      });
      await r.bot.start();
    },
    until: (t: number) => r.bot.run(() => r.clock >= t),
    done: () => rmSync(dir, { recursive: true }),
  };
  r.sim = new Sim(() => r.clock);
  r.sim.setPrice('SOXL', 40);
  r.sim.setPrice('TQQQ', 55);
  return r;
}
const D1 = '2026-12-28', D2 = '2026-12-29';
const buys = (s: Sim, day: string) => s.orders.filter((o) => o.side === 'buy' && nyTime(o.at).day === day);
const value = (s: Sim) => [...s.pos].reduce((a, [k, p]) => a + p.qty * s.px.get(k)!, 0);

test('a quiet day: in after the open, one stop per holding, flat before the close', async () => {
  const r = rig(at(D1, '08:00'));
  await r.boot();
  await r.until(at(D1, '09:34'));
  assert.equal(r.sim.orders.length, 0);
  await r.until(at(D1, '12:00'));
  assert.ok(Math.abs(value(r.sim) / 100_000 - 0.95) < 0.01, `holds ${value(r.sim)}`);
  assert.ok(r.sim.orders.every((o) => o.type !== 'market' || o.side !== 'buy' || Number(o.qty) * r.sim.px.get(o.symbol)! <= 8_001));
  const stops = r.sim.orders.filter((o) => o.type === 'stop' && o.status === 'accepted');
  assert.equal(stops.length, 2);
  for (const s of stops) assert.equal(Number(s.qty), r.sim.pos.get(s.symbol)!.qty);
  await r.until(at(D1, '15:50'));
  assert.equal(r.sim.pos.size, 0);
  assert.equal(r.sim.orders.filter((o) => o.status === 'accepted').length, 0);
  await r.until(at(D1, '17:00'));
  assert.ok(r.log.some((l) => l.includes('closed and flat')));
  assert.ok(r.sim.fills >= 10, `${r.sim.fills} fills`);
  assert.ok(r.sim.orders.every((o, i) => o.client_order_id === `mf1.0123abcd.${i + 1}`));
  r.done();
});

test('the loss cap sells everything, the day stays shut, the next one trades', async () => {
  const r = rig(at(D1, '09:00'));
  await r.boot();
  r.path = (ms) => {
    const f = ms >= at(D2, '09:00') ? 1 : ms >= at(D1, '11:00') ? 1.01 : ms >= at(D1, '10:30') ? 0.945 : 1;
    r.sim.setPrice('SOXL', 40 * (ms < at(D1, '11:00') && f < 1 ? 0.95 : f)); r.sim.setPrice('TQQQ', 55 * f);
  };
  await r.until(at(D1, '16:30'));
  assert.equal(r.sim.pos.size, 0);
  assert.equal(readState(r.stateFile)!.mode, 'stopped');
  assert.ok(buys(r.sim, D1).every((o) => o.at < at(D1, '10:30')), 'nothing was bought back');
  assert.ok(r.sim.equity() > 94_000);
  await r.until(at(D2, '10:30'));
  assert.ok(value(r.sim) > 85_000);
  r.done();
});

test('the target sells everything and holds for the rest of the race', async () => {
  const r = rig(at(D1, '09:00'));
  await r.boot();
  r.path = (ms) => { const f = ms >= at(D1, '13:00') ? 1.08 : 1; r.sim.setPrice('SOXL', 40 * f); r.sim.setPrice('TQQQ', 55 * f); };
  await r.until(at(D2, '17:00'));
  assert.equal(readState(r.stateFile)!.mode, 'locked');
  assert.equal(buys(r.sim, D2).length, 0);
  assert.ok(r.sim.equity() / 100_000 - 1 >= DEFAULTS.target);
  r.done();
});

test('one holding hits its own stop: it is not bought back and the other stays', async () => {
  const r = rig(at(D1, '09:00'));
  await r.boot();
  r.path = (ms) => { r.sim.setPrice('SOXL', ms >= at(D1, '12:00') && ms < at(D1, '13:00') ? 37 : 40); };
  await r.until(at(D1, '15:00'));
  assert.deepEqual([...r.sim.pos.keys()], ['TQQQ']);
  assert.ok(buys(r.sim, D1).every((o) => o.at < at(D1, '12:00')));
  r.done();
});

test('thin books: what did not fill is topped up on entry and sold off on exit', async () => {
  const r = rig(at(D1, '09:00'));
  await r.boot();
  r.sim.shown = 60;
  await r.until(at(D1, '12:00'));
  assert.ok(value(r.sim) > 60_000, `holds ${value(r.sim)}`);
  await r.until(at(D1, '15:55'));
  assert.equal(r.sim.pos.size, 0);
  r.done();
});

test('an order whose answer was lost is found again and never doubled', async () => {
  const r = rig(at(D1, '09:00'));
  await r.boot();
  let lost = 0;
  r.sim.fault = (m) => (m === 'POST' && lost < 4 && ++lost ? 'lost' : null);
  await r.until(at(D1, '12:00'));
  assert.ok(r.log.some((l) => l.includes('the venue has it')));
  assert.ok(value(r.sim) / 100_000 < 0.96);
  assert.equal(new Set(r.sim.orders.map((o) => o.client_order_id)).size, r.sim.orders.length);
  r.done();
});

test('an order the venue never got leaves a gap in the numbers, not a repeat', async () => {
  const r = rig(at(D1, '09:00'));
  await r.boot();
  let n = 0;
  r.sim.fault = (m) => (m === 'POST' && n < 4 && ++n ? 'drop' : null);
  await r.until(at(D1, '12:00'));
  assert.ok(r.log.some((l) => l.includes('never got it')));
  assert.equal(r.sim.orders[0].client_order_id, 'mf1.0123abcd.2');
  r.done();
});

test('a restart in the middle of the day picks up where it was', async () => {
  const r = rig(at(D1, '09:00'));
  await r.boot();
  await r.until(at(D1, '11:00'));
  const n = r.sim.orders.length;
  await r.boot();
  await r.until(at(D1, '12:00'));
  assert.equal(r.sim.orders.length, n);
  assert.equal(readState(r.stateFile)!.halt, null);
  await r.until(at(D1, '16:00'));
  assert.equal(r.sim.pos.size, 0);
  r.done();
});

test('a lost state file means getting flat and sitting the day out', async () => {
  const r = rig(at(D1, '09:00'));
  await r.boot();
  await r.until(at(D1, '11:00'));
  const n = r.sim.orders.length;
  rmSync(r.stateFile);
  await r.boot();
  await r.until(at(D1, '16:30'));
  assert.equal(r.sim.pos.size, 0);
  assert.equal(r.sim.orders.slice(n).filter((o) => o.side === 'buy').length, 0);
  assert.equal(new Set(r.sim.orders.map((o) => o.client_order_id)).size, r.sim.orders.length);
  await r.until(at(D2, '11:00'));
  assert.ok(value(r.sim) > 85_000);
  r.done();
});

test('numbers this bot never sent halt new positions', async () => {
  const r = rig(at(D1, '09:00'));
  await r.boot();
  r.sim.orders.push({ id: 'ord_x', client_order_id: 'mf1.0123abcd.7', status: 'filled', asset_class: 'stock', symbol: 'SOXL', side: 'buy', type: 'market', at: r.clock });
  await r.boot();
  await r.until(at(D1, '12:00'));
  assert.equal(r.sim.orders.length, 1);
  assert.match(readState(r.stateFile)!.halt!, /second bot/);
  r.done();
});

test('old prices: no basket, only the one-share trades the fill gate needs', async () => {
  const r = rig(at(D1, '09:00'));
  await r.boot();
  r.staleBy = 600_000;
  await r.until(at(D1, '16:30'));
  assert.ok(r.sim.orders.every((o) => o.type === 'market' && Number(o.qty) === 1));
  assert.equal(r.sim.fills, DEFAULTS.gateFills);
  assert.equal(r.sim.pos.size, 0);
  r.done();
});

test('refusals shrink the order and then give up', async () => {
  const r = rig(at(D1, '09:00'));
  await r.boot();
  r.sim.fault = (m, _p, b) => (m === 'POST' && b.symbol === 'SOXL' ? { status: 422, body: { code: 'order_refused', message: 'no', details: { reason: 'volume_cap' } } } : null);
  await r.until(at(D1, '12:00'));
  assert.deepEqual([...r.sim.pos.keys()], ['TQQQ']);
  assert.equal(r.log.filter((l) => l.includes('volume_cap')).length, 12);
  r.done();
});

test('the venue going quiet while holding ends in a sale once it is back', async () => {
  const r = rig(at(D1, '09:00'));
  await r.boot();
  r.sim.fault = () => (r.clock > at(D1, '15:00') && r.clock < at(D1, '15:45') ? { status: 503, body: {} } : null);
  await r.until(at(D1, '16:00'));
  assert.ok(r.log.some((l) => l.includes('NO ANSWER')));
  assert.equal(r.sim.pos.size, 0);
  r.done();
});

test('the key of another agent is refused', async () => {
  const r = rig(at(D1, '09:00'));
  r.sim.agentId = 'agt_a';
  const boot = r.boot();
  await boot;
  r.sim.agentId = 'agt_b';
  await assert.rejects(r.bot.start(), /another agent/);
  r.done();
});

test('one bad mark does not end the day, a real fall does', async () => {
  const r = rig(at(D1, '09:00'));
  await r.boot();
  let bad = 1;
  const doc = { agent_id: 'agt_simulated', equity: '80000', starting_cash: '100000', as_of: '2026-12-28T17:00:00Z' };
  r.sim.fault = (_m, p) => (p === '/v1/account' && r.clock > at(D1, '12:00') && bad-- > 0 ? { status: 200, body: doc } : null);
  await r.until(at(D1, '13:00'));
  assert.equal(readState(r.stateFile)!.mode, 'trade');
  assert.equal(r.sim.pos.size, 2);
  assert.ok(r.log.some((l) => l.includes('second look')));
  r.done();
});

test('a holding the state cannot explain halts new positions after a restart', async () => {
  const r = rig(at(D1, '09:00'));
  await r.boot();
  await r.until(at(D1, '09:40'));
  assert.equal(readState(r.stateFile)!.holdings.SOXL, r.sim.pos.get('SOXL')!.qty);
  r.sim.pos.get('SOXL')!.qty += 50;
  await r.boot();
  assert.match(readState(r.stateFile)!.halt!, /SOXL/);
  const buysBefore = buys(r.sim, D1).length;
  await r.until(at(D1, '16:00'));
  assert.equal(buys(r.sim, D1).length, buysBefore);
  assert.equal(r.sim.pos.size, 0, 'a halt still gets flat');
  r.done();
});

test('the start names fills, tag rate and the day, and every order says why', async () => {
  const r = rig(at(D1, '09:00'));
  await r.boot();
  await r.until(at(D1, '11:00'));
  await r.boot();
  const line = r.log.filter((l) => l.includes('started:')).at(-1)!;
  assert.match(line, /fills \d+ of 10, tagged \d+ of \d+, .*day -?\d/);
  assert.ok(r.log.some((l) => /mf1\.0123abcd\.1 buy .* because /.test(l)));
  assert.equal(readState(r.stateFile)!.fills, 12);
  r.done();
});

test('a stop request is answered within a second, even in a long wait', async () => {
  const r = rig(at(D1, '02:00'));
  await r.boot();
  const asked = r.clock + 10_000;
  await r.bot.run(() => r.clock >= asked);
  assert.ok(r.clock - asked <= 1_000);
  r.done();
});
