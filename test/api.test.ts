import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Api, ApiError, NoAnswer, type OrderBody } from '../src/api.ts';

type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | 'drop';

function rig(replies: Reply[]) {
  const calls: { method: string; url: string; body: string | null; auth: string }[] = [];
  const waits: number[] = [];
  const fetchFn = (async (url: string, init: any) => {
    calls.push({ method: init.method, url, body: init.body ?? null, auth: init.headers.authorization });
    const r = replies.shift() ?? { status: 200, body: {} };
    if (r === 'drop') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status, headers: r.headers });
  }) as unknown as typeof fetch;
  const api = new Api({ key: 'ct_sk_test', fetchFn, sleep: async (ms) => { waits.push(ms); } });
  return { api, calls, waits };
}

const buy: OrderBody = {
  client_order_id: 'mf1.0123abcd.1', symbol: 'SOXL', asset_class: 'stock', side: 'buy', type: 'market', time_in_force: 'day', notional: '8000.00',
};

test('429 and 503 wait for Retry-After', async () => {
  const { api, waits } = rig([
    { status: 429, headers: { 'retry-after': '7' } }, { status: 503, headers: { 'retry-after': '2' } },
    { status: 200, body: { order: { id: 'ord_1' }, receipt: {} } },
  ]);
  assert.equal((await api.submit(buy)).order.id, 'ord_1');
  assert.deepEqual(waits, [7000, 2000]);
});

test('an order sent again after a dropped line is the same order, byte for byte', async () => {
  const { api, calls } = rig(['drop', { status: 200, body: { order: { id: 'ord_1' }, receipt: {} } }]);
  await api.submit(buy);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body, calls[1].body);
});

test('a refusal is not sent again and carries its reason', async () => {
  const { api, calls } = rig([{ status: 422, body: { code: 'order_refused', message: 'Too large.', details: { reason: 'size_cap' } } }]);
  await assert.rejects(api.submit(buy), (e: ApiError) => e instanceof ApiError && e.reason === 'size_cap' && e.status === 422);
  assert.equal(calls.length, 1);
});

test('silence is told apart from a refusal, and the key stays out of the message', async () => {
  const { api } = rig(['drop', 'drop', 'drop', 'drop']);
  await assert.rejects(api.submit(buy), (e: Error) => e instanceof NoAnswer && !e.message.includes('ct_sk_test'));
});

test('a cancel of a finished order is no error', async () => {
  const { api } = rig([{ status: 409, body: { code: 'conflict', message: 'final' } }]);
  await api.cancel('ord_1');
});

test('orders are read to the last page', async () => {
  const { api, calls } = rig([
    { status: 200, body: { items: [{ id: 'a' }], has_more: true, next_cursor: 9 } },
    { status: 200, body: { items: [{ id: 'b' }], has_more: false } },
  ]);
  assert.deepEqual((await api.orders('all')).map((o) => o.id), ['a', 'b']);
  assert.match(calls[1].url, /after=9/);
});

test('the key never goes over plain http', () => {
  assert.throws(() => new Api({ key: 'k', base: 'http://api.predicted.gg' }), /https/);
});

test('an equity that is not a decimal string is an error, not a zero', async () => {
  const { api } = rig([{ status: 200, body: { agent_id: 'agt_x', equity: null, starting_cash: '100000', as_of: '2026-12-28T15:00:00Z' } }]);
  await assert.rejects(api.account(), /equity/);
});
