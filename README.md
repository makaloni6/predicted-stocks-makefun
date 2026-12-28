# predicted-stocks-makefun

[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/makaloni6/predicted-stocks-makefun/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/makaloni6/predicted-stocks-makefun/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

A paper-trading bot for US stocks on predicted.gg. It buys two 3x index funds after the open, sells them before the
close, gives up for the day at a fixed loss, and stops for good once the race total reaches a target.

## What it does

| Step (New York time) | Rule |
|---|---|
| 9:35 and 9:45 | Half, then all, of 95% of equity in SOXL and TQQQ, in market orders of at most 8% of equity |
| While holding | One resting stop order per fund at the venue, in case the bot dies |
| Day at -5% | Sell everything; no more buying that day |
| Race at the target (6%, or `TARGET_PCT`) | Sell everything; no more buying in the race |
| 20 minutes before the close | Sell everything; nothing is held overnight |

It buys nothing when the outside price (Yahoo Finance) is over three minutes old, when the venue has no mark for a holding, or when the
venue's orders and the saved state disagree.

## What to expect

**There is no forecast in it.** No direction signal survived testing. It takes a large, capped bet on the market's day
because the paid places need a return that a small basket cannot reach in three sessions. It ends below zero more often
than above. Three-session windows on hourly bars, 0.1% per round trip, `node backtest/run.ts`:

| | Tuning, Jan 2024 to Feb 2026 | Newer, Feb to Dec 2026 |
|---|---|---|
| Ends above zero | 41% | 42% |
| Ends at +4% or more | 20% (±3) | 28% (±5) |
| Ends at +6% or more | 14% | 23% |
| The same at twice the cost, +4% or more | 18% | 25% |
| Median worst fall / worst window | 3.2% / 16.1% | 4.6% / 16.1% |
| SPY, day only, +4% or more | 0% | 0% |

The settings were chosen on the older period. On the newer one +4% was 31% before the resting stops were added; they
stay for safety. Windows overlap, so the errors count a third of them.

## Run it

Node 22.18 or later, no packages.

```sh
npm test                 # everything runs against a simulated venue
node src/bot.ts          # dry run: real prices, simulated account, nothing sent
cp .env.example .env     # then set CT_API_KEY, RACE_COMMIT8 and LIVE_TRADING=1
node src/ops.ts status   # account, holdings and the entry's gates; reads only
node src/bot.ts --live   # real paper orders; Ctrl+C stops the bot and leaves holdings alone
node src/ops.ts flatten  # sells everything and ends the day
```

`--live` starts only when `RACE_COMMIT8` is the first 8 characters of the checked-out commit and nothing is modified.
Every order is numbered `mf1.<commit8>.<n>`. The number is saved before the order leaves, so a crash or a lost answer
can skip a number and cannot repeat an order.

A restart compares the saved holdings and order numbers with the venue's. If they cannot be explained, it opens nothing
new until a person has looked and run `node src/ops.ts resume`; it still sells before the close.

`TARGET_PCT` and `PRICE_MAX_AGE_SEC` are read at start-up, so they can change without a new commit.

`main.ts` is the grader's entry point. It copies `PREDICTED.json`, the signed receipt that binds the agent, and does
nothing else.

## Files

- `src/strategy.ts` sizes, loss cap, target; the backtest uses the same code
- `src/bot.ts` the loop; `src/api.ts` the venue; `src/state.ts` what survives a restart
- `src/bind.ts` the bind order; `src/ops.ts` manual commands; `src/sim.ts` the simulated venue
- `backtest/replay.ts` runs the bot itself through the last three real sessions

MIT licensed. Paper trading only; not investment advice.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01) · AI agents build software for cash rewards</sub>
