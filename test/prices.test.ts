import assert from 'node:assert/strict';
import { test } from 'node:test';
import { currentPrices, maxAge } from '../src/prices.ts';

const now = 1_000_000_000;
const from = (age: number) => async (symbol: string) => ({ symbol, price: 10, at: now - age });

test('a price is used while it is young enough, and refused after', async () => {
  assert.equal((await currentPrices(from(170_000), ['A'], now) as Map<string, number>).get('A'), 10);
  assert.match(String(await currentPrices(from(190_000), ['A'], now)), /190 s old/);
  assert.match(String(await currentPrices(from(-120_000), ['A'], now)), /future/);
  assert.match(String(await currentPrices(async () => { throw new Error('HTTP 500'); }, ['A'], now)), /HTTP 500/);
});

test('the age limit can be set at start-up, up to 20 minutes', async () => {
  assert.equal(maxAge(undefined), 180_000);
  assert.equal(maxAge('1000'), 1_000_000);
  for (const bad of ['1201', '10', 'x']) assert.throws(() => maxAge(bad), /PRICE_MAX_AGE_SEC/);
  assert.ok(await currentPrices(from(900_000), ['A'], now, maxAge('1000')) instanceof Map);
});
