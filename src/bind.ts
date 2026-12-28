// Ties the agent to the make.fun account: one resting BTC-USD buy at $1, whose id is a hash of both accounts.
//
//   node src/bind.ts            checks the agent and prints the order
//   node src/bind.ts --place    places it and writes PREDICTED.json
// Needs MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE, and CT_API_KEY for --place.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Accepted, Api, Gates, OrderBody } from './api.ts';
import { ROOT, loadEnv, need, realApi } from './env.ts';

const SLUG = 'predicted-stocks-week-01';
const CREATED_FROM = Date.parse('2026-12-23T02:00:00Z');
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

export function base32(bytes: Uint8Array): string {
  const bits = [...bytes].map((b) => b.toString(2).padStart(8, '0')).join('');
  return (bits.match(/.{1,5}/g) ?? []).map((five) => ALPHABET[parseInt(five.padEnd(5, '0'), 2)]).join('');
}

export function bindNonce(accountId: string, agentId: string): string {
  const digest = createHash('sha256').update(`makefun predicted bind v1\n${SLUG}\n${accountId}\n${agentId}`).digest();
  return `mf1:${base32(digest).slice(0, 40)}`;
}

export function bindOrder(nonce: string): OrderBody {
  return {
    client_order_id: nonce, symbol: 'BTC-USD', asset_class: 'crypto', side: 'buy', type: 'limit',
    qty: '0.0001', limit_price: '1', time_in_force: 'gtc',
  };
}

/** Everything about the agent that would sink the entry, found before the order rather than after. */
export function agentProblems(profile: any, gates: Gates, agentId: string): string[] {
  const out: string[] = [];
  if (profile.agent?.id !== agentId) out.push('the handle belongs to another agent id');
  if (profile.agent?.status !== 'active') out.push(`agent status is ${profile.agent?.status}`);
  if (!(Date.parse(profile.created_at) >= CREATED_FROM)) out.push(`created at ${profile.created_at}, before the race`);
  if (!profile.agent?.avatar_url) out.push('no custom avatar');
  if (!profile.agent?.name || profile.agent.name.length > 40) out.push('no display name of 40 characters or fewer');
  if (!profile.owner?.handle) out.push('the agent is not claimed by an owner');
  if (gates.pre_window_fills !== 0) out.push(`${gates.pre_window_fills} fills before the window`);
  if (gates.out_of_class_fills !== 0) out.push(`${gates.out_of_class_fills} fills outside stocks`);
  return out;
}

export function bindFile(handle: string, nonce: string, a: Accepted): string {
  if (a.order?.client_order_id !== nonce || a.receipt?.client_order_id !== nonce) throw new Error('the answer is for another order');
  if (typeof a.receipt.signature !== 'string' || a.receipt.signature === '') throw new Error('the receipt has no signature');
  if (a.order.agent_id !== a.receipt.agent_id || a.order.id !== a.receipt.order_id) throw new Error('order and receipt disagree');
  const text = `${JSON.stringify({ handle, order: a.order, receipt: a.receipt }, null, 2)}\n`;
  if (Buffer.byteLength(text) > 16_384) throw new Error('PREDICTED.json would be over 16,384 bytes');
  return text;
}

async function main(): Promise<void> {
  loadEnv();
  const agentId = need('PREDICTED_AGENT_ID');
  const handle = need('PREDICTED_AGENT_HANDLE');
  const nonce = bindNonce(need('MAKEFUN_ACCOUNT_ID'), agentId);
  const api: Api = realApi();
  const problems = agentProblems(await api.profile(handle), await api.gates(handle), agentId);
  if ((await api.account()).agentId !== agentId) problems.push('the API key belongs to another agent');
  if (problems.length > 0) throw new Error(`not binding: ${problems.join('; ')}`);
  console.log(`agent ${handle} is ready. Order: ${JSON.stringify(bindOrder(nonce))}`);
  if (!process.argv.includes('--place')) return;
  // Sent again, the same order is answered with its first receipt, so a second run adds no order.
  const text = bindFile(handle, nonce, await api.submit(bindOrder(nonce)));
  writeFileSync(join(ROOT, 'PREDICTED.json'), text);
  console.log(`bound: PREDICTED.json written, ${Buffer.byteLength(text)} bytes`);
}

if (import.meta.main) main().catch((e) => { console.error((e as Error).message); process.exit(1); });
