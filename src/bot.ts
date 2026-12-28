// The live bot. One step every few seconds: read the account, decide, send at most a few orders, save.
//
//   node src/bot.ts          dry run: real prices, an account simulated in memory, nothing sent
//   node src/bot.ts --live   real orders; also needs LIVE_TRADING=1, CT_API_KEY and RACE_COMMIT8
import { join } from 'node:path';
import { Api, ApiError, FINAL, NoAnswer, type Order, type OrderBody, type Position } from './api.ts';
import { RACE_TO, liveSession, nyTime, sessionOf } from './calendar.ts';
import { LOCK_FILE, ROOT, STATE_FILE, boundAgent, checkedCommit, loadEnv, logger, realApi, sleep } from './env.ts';
import { currentPrices, maxAge, yahoo, type QuoteSource } from './prices.ts';
import { Sim } from './sim.ts';
import { freshState, readState, takeLock, writeState, type State } from './state.ts';
import { DEFAULTS, buyShortfall, checkConfig, decideMode, stopPrice, withTarget, type Config } from './strategy.ts';

export interface Deps {
  api: Api;
  prices: QuoteSource;
  config: Config;
  handle: string;
  agentId: string;
  commit8: string;
  stateFile: string;
  priceAgeMs?: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
}

const usd = (x: number) => x.toFixed(2);
const pct = (x: number) => `${(100 * x).toFixed(2)}%`;
const REFUSALS = 12;

export class Bot {
  d: Deps;
  s!: State;

  constructor(d: Deps) {
    checkConfig(d.config);
    if (!/^[0-9a-f]{8}$/.test(d.commit8)) throw new Error(`RACE_COMMIT8 must be 8 lowercase hex characters, got "${d.commit8}"`);
    this.d = d;
  }

  save(): void { writeState(this.d.stateFile, this.s); }

  /** Match what was saved against what the venue has, before anything is sent. */
  async start(): Promise<void> {
    const { api, agentId, commit8, stateFile, log } = this.d;
    const acct = await api.account();
    if (acct.agentId !== agentId) throw new Error('the API key belongs to another agent than PREDICTED.json');
    const prefix = `mf1.${commit8}.`;
    const used = (await api.orders('all')).filter((o) => o.client_order_id.startsWith(prefix))
      .map((o) => Number(o.client_order_id.slice(prefix.length)));
    const next = Math.max(0, ...used) + 1;
    const saved = readState(stateFile);
    if (saved && (saved.commit8 !== commit8 || saved.agentId !== agentId)) {
      throw new Error(`${stateFile} is from commit ${saved.commit8} or another agent; the code must not change once racing. Ask before removing it`);
    }
    this.s = saved ?? freshState(commit8, agentId, acct.startingCash);
    if (!saved && used.length > 0) {
      // The day's opening equity and what was done today are gone, so the rest of the day is only for getting flat.
      this.s.next = next;
      Object.assign(this.s, { day: nyTime(this.d.now()).day, dayOpen: acct.equity, mode: 'stopped', entered: true });
      log('STATE LOST: orders of this commit exist but no state file. No basket today; the next session is normal');
    } else if (next > this.s.next) {
      this.s.next = next;
      this.s.halt = 'the venue has order numbers this state never sent: is a second bot running?';
    }
    const now = await api.positions();
    if (saved && !this.s.halt && this.s.day === nyTime(this.d.now()).day) {
      // Less than was saved is a resting stop that sold. More has no explanation, unless an answer was lost.
      const odd = now.filter((p) => Number(p.qty) > (this.s.holdings[p.symbol] ?? 0) + 1e-9 && this.s.pending?.symbol !== p.symbol);
      if (odd.length > 0) this.s.halt = `the venue holds more ${odd.map((p) => p.symbol).join(', ')} than this bot bought`;
    }
    this.save();
    if (this.s.halt) log(`HALTED: ${this.s.halt}. No new position until "node src/ops.ts resume"`);
    const g = await api.gates(this.d.handle);
    const day = this.s.dayOpen > 0 ? acct.equity / this.s.dayOpen - 1 : 0;
    log(`started: fills ${g.window_fills} of 10, tagged ${g.tagged_orders} of ${g.orders_accepted}, holding ${now.map((p) => `${p.symbol} ${p.qty}`).join(', ') || 'nothing'}, day ${pct(day)}`);
    log(`         equity ${usd(acct.equity)}, race ${pct(acct.equity / this.s.raceOpen - 1)}, next order ${this.s.next}, mode ${this.s.mode}, target ${pct(this.d.config.target)}`);
  }

  /** One step. Answers how long to wait before the next. */
  async step(): Promise<number> {
    const { api, config: c, log } = this.d;
    const now = this.d.now();
    const t = nyTime(now);
    const session = liveSession(t);
    if (!session) return this.#closed(t);

    await this.#settlePending();
    const [first, all] = await Promise.all([api.account(), api.positions()]);
    let acct = first;
    const held = all.filter((p) => p.assetClass === 'stock' && Number(p.qty) > 0);
    const strange = all.filter((p) => p.assetClass !== 'stock' || Number(p.qty) < 0 || !(p.symbol in c.weights || p.symbol === c.gateSymbol));
    if (strange.length > 0 && !this.s.halt) {
      this.s.halt = `unexpected position in ${strange.map((p) => p.symbol).join(', ')}`;
      this.save();
      log(`HALTED: ${this.s.halt}`);
    }

    if (this.s.day !== t.day) {
      if (held.length > 0) {
        log(`positions left from ${this.s.day || 'before'}: selling them before the day starts`);
        await this.flatten(held);
        return 3_000;
      }
      Object.assign(this.s, {
        day: t.day, dayOpen: acct.equity, mode: this.s.mode === 'locked' ? 'locked' : 'trade', firstBuy: null, entered: false, refused: {},
      });
      this.save();
      log(`day ${t.day} opens with ${usd(acct.equity)}, loss cap at ${usd(acct.equity * (1 - c.dailyLossCap))}, target at ${usd(this.s.raceOpen * (1 + c.target))}`);
    }

    const judge = (equity: number) => decideMode({ equity, dayOpen: this.s.dayOpen, raceOpen: this.s.raceOpen }, this.s.mode, c);
    let mode = judge(acct.equity);
    if (mode !== this.s.mode) {
      // One wild bid can move the marks for a moment, and neither a stop nor a lock can be taken back.
      await this.d.sleep(2_000);
      acct = await api.account();
      if (judge(acct.equity) !== mode) {
        log(`equity read ${usd(first.equity)}, then ${usd(acct.equity)} on a second look: carrying on`);
        mode = this.s.mode;
      }
    }
    this.s.equity = acct.equity;
    this.s.holdings = Object.fromEntries(held.map((p) => [p.symbol, Number(p.qty)]));
    this.save();
    if (mode !== this.s.mode) {
      this.s.mode = mode;
      this.save();
      log(`${mode === 'stopped' ? 'LOSS CAP' : 'TARGET'} at ${usd(acct.equity)}: day ${pct(acct.equity / this.s.dayOpen - 1)}, race ${pct(acct.equity / this.s.raceOpen - 1)}. Selling everything`);
    }

    const leaving = t.min >= session.close - c.exitBeforeClose;
    if (leaving || mode !== 'trade') {
      if (held.length > 0) { await this.flatten(held); return 2_000; }
      if (await this.#cancelOpen()) return 2_000;
      if (!leaving && await this.#gateTrade(t.min)) return 5_000;
      return 20_000;
    }

    if (!this.s.entered) {
      await this.#enter(t.min, held, acct.atCost);
      return 5_000;
    }
    await this.#guard(held);
    if (held.length === 0 && await this.#gateTrade(t.min)) return 5_000;
    log(`holding ${held.map((p) => `${p.symbol} ${p.qty}`).join(', ') || 'nothing'}; equity ${usd(acct.equity)}, day ${pct(acct.equity / this.s.dayOpen - 1)}, race ${pct(acct.equity / this.s.raceOpen - 1)}`);
    return 10_000;
  }

  async #closed(t: { day: string; min: number }): Promise<number> {
    const s = sessionOf(t.day);
    if (s && t.min >= s.close && t.min < s.close + 10) {
      const left = await this.d.api.positions();
      this.d.log(left.length > 0
        ? `NOT FLAT after the close: ${left.map((p) => `${p.symbol} ${p.qty}`).join(', ')}. A person must look`
        : 'closed and flat');
      return 300_000;
    }
    const wait = s && t.min < s.open ? (s.open - t.min) * 60_000 : 300_000;
    return Math.max(1_000, Math.min(300_000, wait));
  }

  /** Buy towards the basket, one capped order per symbol, then call it done. */
  async #enter(min: number, held: Position[], atCost: boolean): Promise<void> {
    const { config: c, log } = this.d;
    if (this.s.halt) return;
    const share = c.tranches.filter((x) => min >= x.at).at(-1)?.share ?? 0;
    if (share === 0) return;
    const symbols = Object.keys(c.weights);
    const late = min >= c.lastEntry || (this.s.firstBuy !== null && min >= this.s.firstBuy + c.entryMinutes);
    const gap = (sym: string, of: number) => {
      const p = held.find((h) => h.symbol === sym);
      return buyShortfall(sym, p ? Number(p.qty) * (p.mark ?? p.avgCost) : 0, this.s.dayOpen, of, c);
    };
    if (late || symbols.every((sym) => gap(sym, 1) === 0 || (this.s.refused[sym] ?? 0) >= REFUSALS)) {
      this.s.entered = true;
      this.save();
      log(`entry over: ${held.map((p) => `${p.symbol} ${p.qty}`).join(', ') || 'nothing bought'}`);
      return;
    }
    if (atCost) { log('no buy: the venue has no mark for a position'); return; }
    const px = await currentPrices(this.d.prices, symbols, this.d.now(), this.d.priceAgeMs);
    if (typeof px === 'string') { log(`no buy: ${px}`); return; }
    for (const sym of symbols) {
      const refusals = this.s.refused[sym] ?? 0;
      if (refusals >= REFUSALS) continue;
      const qty = Math.floor(gap(sym, share) / 2 ** Math.min(3, refusals) / px.get(sym)!);
      if (qty < 1) continue;
      this.s.firstBuy ??= min;
      await this.#market(sym, 'buy', String(qty), sym, `it is ${usd(gap(sym, share))} dollars below its target size, last price ${usd(px.get(sym)!)}`);
    }
  }

  /** Keep one resting stop per holding, for its whole size. */
  async #guard(held: Position[]): Promise<void> {
    const open = (await this.d.api.orders('open')).filter((o) => o.asset_class === 'stock');
    for (const p of held) {
      const mine = open.filter((o) => o.symbol === p.symbol && o.type === 'stop' && o.side === 'sell');
      if (mine.length === 1 && Number(mine[0].qty) === Number(p.qty)) continue;
      const use = `stop ${p.symbol}`;
      if ((this.s.refused[use] ?? 0) >= 5) continue;
      if (mine.length > 0) { await this.#cancelAll(mine); continue; }
      await this.#send({
        client_order_id: '', symbol: p.symbol, asset_class: 'stock', side: 'sell', type: 'stop', time_in_force: 'day',
        qty: p.qty, stop_price: usd(stopPrice(p.avgCost, this.d.config)),
      }, use, 'it caps the loss if this bot dies');
    }
  }

  /** Cancel what rests, make sure it is gone, then sell what is really held. */
  async flatten(held: Position[]): Promise<void> {
    if (await this.#cancelOpen()) held = (await this.d.api.positions()).filter((p) => p.assetClass === 'stock' && Number(p.qty) > 0);
    for (const p of held) await this.#market(p.symbol, 'sell', p.qty, `sell ${p.symbol}`, `getting flat (${this.s.mode === 'trade' ? 'end of day' : this.s.mode})`);
  }

  /** Cancels open stock orders. True when there were any. The bind order is crypto and stays. */
  async #cancelOpen(): Promise<boolean> {
    const open = (await this.d.api.orders('open')).filter((o) => o.asset_class === 'stock');
    if (open.length > 0) await this.#cancelAll(open);
    return open.length > 0;
  }

  async #cancelAll(orders: Order[]): Promise<void> {
    for (const o of orders) await this.d.api.cancel(o.id);
    for (const o of orders) await this.#untilFinal(o.id);
  }

  /** One share in and out, so that a race with no basket still has the fills an entry needs. */
  async #gateTrade(min: number): Promise<boolean> {
    const { api, config: c, handle, log } = this.d;
    if (this.s.halt || min < c.lastEntry || (this.s.refused.gate ?? 0) >= REFUSALS) return false;
    const { window_fills } = await api.gates(handle);
    if (window_fills >= c.gateFills) return false;
    log(`${window_fills} fills so far, ${c.gateFills} wanted: one share of ${c.gateSymbol} in and out`);
    const got = await this.#market(c.gateSymbol, 'buy', '1', 'gate', 'the entry needs fills');
    if (got && Number(got.filled_qty) > 0) await this.#market(c.gateSymbol, 'sell', got.filled_qty, `sell ${c.gateSymbol}`, 'the entry needs fills');
    return true;
  }

  /** A market order, followed until it is final. */
  async #market(symbol: string, side: 'buy' | 'sell', qty: string, use: string, why: string): Promise<Order | null> {
    const sent = await this.#send({ client_order_id: '', symbol, asset_class: 'stock', side, type: 'market', time_in_force: 'day', qty }, use, why);
    if (!sent) return null;
    const o = await this.#untilFinal(sent.id);
    if (Number(o.filled_qty) > 0) {
      this.s.fills += 1;
      this.s.holdings[symbol] = (this.s.holdings[symbol] ?? 0) + (side === 'buy' ? 1 : -1) * Number(o.filled_qty);
      this.save();
    }
    this.d.log(`  ${o.client_order_id} ${o.status}: ${o.filled_qty} of ${qty}${o.avg_fill_price ? ` at ${o.avg_fill_price}` : ''}${o.reason ? ` (${o.reason})` : ''}`);
    return o;
  }

  /** The number is saved as used, and the order as unanswered, before it leaves. */
  async #send(body: OrderBody, use: string, why: string): Promise<Order | null> {
    body.client_order_id = `mf1.${this.d.commit8}.${this.s.next}`;
    this.s.next += 1;
    this.s.pending = body;
    this.save();
    this.d.log(`${body.client_order_id} ${body.side} ${body.qty} ${body.symbol} ${body.type}${body.stop_price ? ` ${body.stop_price}` : ''} because ${why}`);
    try {
      const { order } = await this.d.api.submit(body);
      this.s.pending = null;
      this.s.refused[use] = 0;
      this.save();
      return order;
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      this.s.pending = null;
      this.s.refused[use] = (this.s.refused[use] ?? 0) + 1;
      this.save();
      this.d.log(`  refused: ${e.message}`);
      return null;
    }
  }

  /** After a lost answer: ask by our own id. The order either exists, and shows in the positions, or never will. */
  async #settlePending(): Promise<void> {
    const p = this.s.pending;
    if (!p) return;
    const o = await this.d.api.find(p.client_order_id);
    if (o) await this.#untilFinal(o.id, o.type === 'stop');
    this.d.log(`${p.client_order_id} had no answer: ${o ? `the venue has it (${o.status})` : 'the venue never got it'}`);
    this.s.pending = null;
    this.save();
  }

  async #untilFinal(id: string, resting = false): Promise<Order> {
    for (let i = 0; ; i++) {
      const o = await this.d.api.order(id);
      if (FINAL.has(o.status) || resting) return o;
      if (i === 10) await this.d.api.cancel(id);
      if (i === 25) throw new Error(`${o.client_order_id} is still ${o.status} after a cancel`);
      await this.d.sleep(700);
    }
  }

  async run(stop: () => boolean): Promise<void> {
    while (!stop()) {
      let wait = 5_000;
      try {
        wait = await this.step();
      } catch (e) {
        this.d.log(`${e instanceof NoAnswer ? 'NO ANSWER' : 'ERROR'}: ${(e as Error).message}`);
      }
      // In short naps, so that Ctrl+C is answered at once and not after a five-minute wait.
      for (let left = wait; left > 0 && !stop(); left -= 1_000) await this.d.sleep(Math.min(left, 1_000));
    }
  }
}

async function main(): Promise<void> {
  loadEnv();
  const live = process.argv.includes('--live');
  const config = withTarget(DEFAULTS, process.env.TARGET_PCT);
  let stopping = false;
  process.on('SIGINT', () => {
    if (stopping) process.exit(130);
    stopping = true;
    console.log('stopping after this step (Ctrl+C again to quit now). Holdings stay: use "npm run flatten" to sell');
  });
  const common = { priceAgeMs: maxAge(process.env.PRICE_MAX_AGE_SEC), config, now: Date.now, sleep, prices: yahoo };
  if (!live) {
    const sim = new Sim(Date.now);
    const prices: QuoteSource = async (s) => { const q = await yahoo(s); sim.setPrice(s, q.price); return q; };
    for (const s of new Set([...Object.keys(config.weights), config.gateSymbol])) await prices(s);
    const log = logger('dry-run.log');
    log('DRY RUN: a simulated account, no order leaves this machine');
    const stateFile = join(ROOT, 'state', `dry-${process.pid}.json`);
    const bot = new Bot({ ...common, prices, api: new Api({ key: 'none', fetchFn: sim.fetch }), handle: 'dry', agentId: sim.agentId, commit8: '00000000', stateFile, log });
    await bot.start();
    // The simulated holdings need fresh prices too, not only the entry.
    return bot.run(() => { for (const s of sim.pos.keys()) prices(s).catch(() => {}); return stopping; });
  }
  if (process.env.LIVE_TRADING !== '1') throw new Error('--live also needs LIVE_TRADING=1');
  const commit8 = checkedCommit();
  const agent = boundAgent();
  const release = takeLock(LOCK_FILE);
  try {
    const bot = new Bot({ ...common, ...agent, api: realApi(), commit8, stateFile: STATE_FILE, log: logger('live.log') });
    await bot.start();
    await bot.run(() => stopping || Date.now() > Date.parse(RACE_TO));
  } finally {
    release();
  }
}

if (import.meta.main) main().catch((e) => { console.error(`stopped: ${(e as Error).message}`); process.exit(1); });
