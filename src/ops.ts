// What a person does by hand.
//
//   node src/ops.ts status    account, holdings, open orders and the entry's gates; reads only
//   node src/ops.ts flatten   sells every stock holding and ends the day (stop the bot first)
//   node src/ops.ts resume    clears a halt, after a person has found the cause
import { FINAL } from './api.ts';
import { Bot } from './bot.ts';
import { liveSession, nyTime, tokyoTime } from './calendar.ts';
import { LOCK_FILE, STATE_FILE, boundAgent, checkedCommit, loadEnv, logger, realApi, sleep } from './env.ts';
import { yahoo } from './prices.ts';
import { readState, takeLock, writeState } from './state.ts';
import { DEFAULTS } from './strategy.ts';

async function status(): Promise<void> {
  const api = realApi();
  const agent = boundAgent();
  const [acct, pos, orders, gates, profile] = await Promise.all([
    api.account(), api.positions(), api.orders('all'), api.gates(agent.handle), api.profile(agent.handle),
  ]);
  const s = readState(STATE_FILE);
  const open = orders.filter((o) => !FINAL.has(o.status));
  const tagged = gates.orders_accepted ? gates.tagged_orders / gates.orders_accepted : 0;
  const mark = (ok: boolean) => (ok ? 'ok  ' : 'NOT ');
  console.log([
    `${tokyoTime(Date.now())} JST / New York ${nyTime(Date.now()).day} ${nyTime(Date.now()).clock}`,
    `equity ${acct.equity.toFixed(2)}, race ${(100 * (acct.equity / acct.startingCash - 1)).toFixed(2)}%${s ? `, mode ${s.mode}${s.halt ? `, HALTED: ${s.halt}` : ''}` : ', no state file yet'}`,
    `holdings: ${pos.map((p) => `${p.symbol} ${p.qty}`).join(', ') || 'none'}`,
    `open orders: ${open.map((o) => `${o.side} ${o.symbol} ${o.type}`).join(', ') || 'none'}`,
    `${mark(profile.agent.status !== 'gone')} agent status ${profile.agent.status}`,
    `${mark(Boolean(profile.agent.avatar_url))} avatar, name "${profile.agent.name}"`,
    `${mark(gates.pre_window_fills === 0)} fills before the window: ${gates.pre_window_fills}`,
    `${mark(gates.out_of_class_fills === 0)} fills outside stocks: ${gates.out_of_class_fills}`,
    `${mark(gates.window_fills >= 10)} fills in the window: ${gates.window_fills} of 10`,
    `${mark(tagged >= 0.8)} tagged orders: ${gates.tagged_orders} of ${gates.orders_accepted} (80% needed)`,
  ].join('\n'));
}

async function flatten(): Promise<void> {
  const commit8 = checkedCommit();
  const release = takeLock(LOCK_FILE);
  try {
    if (!liveSession(nyTime(Date.now()))) throw new Error('the market is closed, so nothing can be sold now');
    const bot = new Bot({
      ...boundAgent(), api: realApi(), prices: yahoo, config: DEFAULTS, commit8, stateFile: STATE_FILE, now: Date.now, sleep, log: logger('live.log'),
    });
    await bot.start();
    // A stopped day is what sells everything and buys nothing back, here and when the bot is started again.
    if (bot.s.mode !== 'locked') bot.s.mode = 'stopped';
    if (bot.s.day !== nyTime(Date.now()).day) Object.assign(bot.s, { day: nyTime(Date.now()).day, dayOpen: (await bot.d.api.account()).equity });
    bot.s.entered = true;
    bot.save();
    for (let i = 0; i < 40; i++) {
      const held = (await bot.d.api.positions()).filter((p) => p.assetClass === 'stock' && Number(p.qty) > 0);
      if (held.length === 0) { console.log('flat. The bot stays out for the rest of the day'); return; }
      await bot.flatten(held);
    }
    throw new Error('still holding after 40 rounds: sell by hand on predicted.gg');
  } finally {
    release();
  }
}

function resume(): void {
  const release = takeLock(LOCK_FILE);
  const s = readState(STATE_FILE);
  if (s) { console.log(`cleared: ${s.halt ?? 'nothing was halted'}`); s.halt = null; writeState(STATE_FILE, s); } else console.log('no state file');
  release();
}

loadEnv();
const what = process.argv[2];
const run = what === 'status' ? status : what === 'flatten' ? flatten : what === 'resume' ? async () => resume() : null;
if (!run) { console.error('usage: node src/ops.ts status | flatten | resume'); process.exit(2); }
run().catch((e) => { console.error((e as Error).message); process.exit(1); });
