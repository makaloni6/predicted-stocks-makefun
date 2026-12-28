import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { agentProblems, base32, bindFile, bindNonce, bindOrder } from '../src/bind.ts';

const agent = `agt_${'a'.repeat(26)}`;
const gates = { pre_window_fills: 0, window_fills: 0, out_of_class_fills: 0, liquidations: 0, orders_accepted: 0, tagged_orders: 0 };
const good = { agent: { id: agent, status: 'active', name: 'Harbor Day', avatar_url: '/a' }, owner: { handle: 'o' }, created_at: '2026-12-27T00:00:00Z' };

test('base32 matches the RFC 4648 vectors, lowercase and unpadded', () => {
  for (const [a, b] of [['f', 'my'], ['fo', 'mzxq'], ['foo', 'mzxw6'], ['foob', 'mzxw6yq'], ['fooba', 'mzxw6ytb'], ['foobar', 'mzxw6ytboi']]) {
    assert.equal(base32(Buffer.from(a)), b);
  }
});

test('the nonce has the wanted form and depends on both accounts', () => {
  const n = bindNonce('acct', agent);
  assert.match(n, /^mf1:[a-z2-7]{40}$/);
  assert.equal(n, bindNonce('acct', agent));
  assert.notEqual(n, bindNonce('other', agent));
  assert.notEqual(n, bindNonce('acct', 'agt_b'));
});

test('an agent that would sink the entry is caught before the order', () => {
  assert.deepEqual(agentProblems(good, gates, agent), []);
  assert.equal(agentProblems({ ...good, created_at: '2026-12-23T01:59:59Z' }, gates, agent).length, 1);
  assert.equal(agentProblems({ ...good, agent: { ...good.agent, avatar_url: undefined } }, gates, agent).length, 1);
  assert.equal(agentProblems(good, { ...gates, out_of_class_fills: 1, pre_window_fills: 2 }, agent).length, 2);
});

test('the bind file needs a signed receipt for this very order, and main.ts copies it byte for byte', () => {
  const nonce = bindNonce('acct', agent);
  const order: any = { ...bindOrder(nonce), id: 'ord_1', agent_id: agent, status: 'accepted' };
  const receipt = { client_order_id: nonce, agent_id: agent, order_id: 'ord_1', signature: 'sig' };
  assert.throws(() => bindFile('h', nonce, { order, receipt: { ...receipt, signature: '' } }), /signature/);
  assert.throws(() => bindFile('h', bindNonce('x', agent), { order, receipt }), /another order/);
  const text = bindFile('h', nonce, { order, receipt });
  const dir = mkdtempSync(join(tmpdir(), 'bind-'));
  writeFileSync(join(dir, 'PREDICTED.json'), text);
  for (const out of ['a', 'b']) {
    const r = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'main.ts')], { env: { MAKEFUN_BOT_DIR: dir, MAKEFUN_OUTPUT_DIR: join(dir, out) } });
    assert.equal(r.status, 0, String(r.stderr));
    assert.equal(readFileSync(join(dir, out, 'PREDICTED.json'), 'utf8'), text);
  }
  rmSync(dir, { recursive: true });
});
