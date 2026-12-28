import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULTS, checkConfig, decideMode, buyShortfall, withTarget } from '../src/strategy.ts';

const eq = { equity: 100_000, dayOpen: 100_000, raceOpen: 100_000 };

test('the shipped settings pass their own limits', () => {
  assert.doesNotThrow(() => checkConfig(DEFAULTS));
});

test('settings past the hard limits are refused', () => {
  assert.throws(() => checkConfig({ ...DEFAULTS, gross: 1.01 }), /gross/);
  assert.throws(() => checkConfig({ ...DEFAULTS, dailyLossCap: 0.06 }), /dailyLossCap/);
  assert.throws(() => checkConfig({ ...DEFAULTS, maxOrderShare: 0.25 }), /maxOrderShare/);
  assert.throws(() => checkConfig({ ...DEFAULTS, weights: { SOXL: 0.8, TQQQ: 0.2 } }), /SOXL/);
  assert.throws(() => checkConfig({ ...DEFAULTS, weights: { SOXL: 0.5, TQQQ: 0.4 } }), /weights/);
});

test('the target can be moved at start-up, inside bounds only', () => {
  assert.equal(withTarget(DEFAULTS, '7.5').target, 0.075);
  assert.equal(withTarget(DEFAULTS, undefined).target, DEFAULTS.target);
  assert.throws(() => withTarget(DEFAULTS, '0.5'), /TARGET_PCT/);
  assert.throws(() => withTarget(DEFAULTS, 'abc'), /TARGET_PCT/);
});

test('the daily loss cap stops the day', () => {
  const cap = DEFAULTS.dailyLossCap;
  assert.equal(decideMode({ ...eq, equity: 100_000 * (1 - cap) + 1 }, 'trade', DEFAULTS), 'trade');
  assert.equal(decideMode({ ...eq, equity: 100_000 * (1 - cap) }, 'trade', DEFAULTS), 'stopped');
});

test('a stop holds for the day even when equity comes back', () => {
  assert.equal(decideMode(eq, 'stopped', DEFAULTS), 'stopped');
});

test('the target locks on the race total, not on the day', () => {
  const t = DEFAULTS.target;
  const late = { raceOpen: 100_000, dayOpen: 100_000 * (1 + t) - 500, equity: 100_000 * (1 + t) };
  assert.equal(decideMode(late, 'trade', DEFAULTS), 'locked');
  assert.equal(decideMode({ ...late, equity: late.dayOpen }, 'trade', DEFAULTS), 'trade');
  assert.equal(decideMode({ ...late, equity: late.dayOpen }, 'locked', DEFAULTS), 'locked');
});

test('a buy closes the shortfall in capped slices and never past the target', () => {
  const [sym, w] = Object.entries(DEFAULTS.weights)[0];
  const goal = 100_000 * DEFAULTS.gross * w;
  assert.equal(buyShortfall(sym, 0, 100_000, 1, DEFAULTS), 100_000 * DEFAULTS.maxOrderShare);
  assert.equal(buyShortfall(sym, goal - 2_000, 100_000, 1, DEFAULTS), 2_000);
  assert.equal(buyShortfall(sym, goal - 50, 100_000, 1, DEFAULTS), 0);
  assert.equal(buyShortfall(sym, goal + 5_000, 100_000, 1, DEFAULTS), 0);
  assert.equal(buyShortfall('SPY', 0, 100_000, 1, DEFAULTS), 0);
});

test('a tranche fraction limits how much may be held so far', () => {
  const [sym, w] = Object.entries(DEFAULTS.weights)[0];
  const half = (100_000 * DEFAULTS.gross * w) / 2;
  assert.equal(buyShortfall(sym, half, 100_000, 0.5, DEFAULTS), 0);
});
