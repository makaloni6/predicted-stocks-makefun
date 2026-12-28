// predicted.gg over HTTP: the calls this bot needs, with their failures told apart.
import { RACE_FROM, RACE_TO } from './calendar.ts';

export interface OrderBody {
  client_order_id: string;
  symbol: string;
  asset_class: 'stock' | 'crypto';
  side: 'buy' | 'sell';
  type: 'market' | 'limit' | 'stop';
  time_in_force: 'day' | 'gtc';
  qty?: string;
  notional?: string;
  limit_price?: string;
  stop_price?: string;
  position_effect?: 'open' | 'close';
}
export interface Order {
  id: string; client_order_id: string; agent_id: string; symbol: string; asset_class: string;
  side: string; type: string; status: string; filled_qty: string; qty?: string; notional?: string;
  avg_fill_price?: string; reason?: string; accepted_at: string;
}
export interface Accepted { order: Order; receipt: Record<string, unknown> }
export interface Account { agentId: string; equity: number; startingCash: number; atCost: boolean; asOf: number }
export interface Position { symbol: string; assetClass: string; qty: string; avgCost: number; mark: number | null }
export interface Gates {
  pre_window_fills: number; window_fills: number; out_of_class_fills: number;
  liquidations: number; orders_accepted: number; tagged_orders: number;
}

export const FINAL = new Set(['filled', 'cancelled', 'rejected', 'expired']);

/** The venue answered, and the answer was no. */
export class ApiError extends Error {
  status: number;
  code: string;
  reason: string;
  constructor(status: number, code: string, reason: string, message: string) {
    super(`HTTP ${status} ${code}${reason ? ` (${reason})` : ''}: ${message}`);
    this.status = status; this.code = code; this.reason = reason;
  }
}
/** No answer came, so whether the request took effect is not known. */
export class NoAnswer extends Error {}

export interface ApiOptions {
  base?: string;
  key: string;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  tries?: number;
}

const num = (x: unknown, what: string): number => {
  const n = Number(x);
  if (typeof x !== 'string' || !Number.isFinite(n)) throw new Error(`${what} is not a decimal string`);
  return n;
};

export class Api {
  #base: string;
  #key: string;
  #fetch: typeof fetch;
  #sleep: (ms: number) => Promise<void>;
  #tries: number;

  constructor(o: ApiOptions) {
    this.#base = (o.base ?? 'https://api.predicted.gg').replace(/\/+$/, '');
    if (!/^https:\/\//.test(this.#base) && !/^http:\/\/127\.0\.0\.1[:/]/.test(this.#base)) {
      throw new Error('the API address must be https');
    }
    this.#key = o.key;
    this.#fetch = o.fetchFn ?? fetch;
    this.#sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.#tries = o.tries ?? 4;
  }

  /** Repeats what is safe to repeat: every GET, a DELETE, and an order, which the venue keys by its id. */
  async #call(method: string, path: string, body?: unknown): Promise<any> {
    let last = '';
    for (let i = 0; i < this.#tries; i++) {
      let res: Response;
      let text: string;
      try {
        res = await this.#fetch(this.#base + path, {
          method,
          headers: { accept: 'application/json', authorization: `Bearer ${this.#key}`, ...(body ? { 'content-type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(10_000),
        });
        text = await res.text();
      } catch (e) {
        last = (e as Error).name;
        if (i + 1 < this.#tries) await this.#sleep(1000 * 2 ** i);
        continue;
      }
      if (res.ok) return JSON.parse(text);
      if (res.status === 429 || res.status >= 500) {
        last = `HTTP ${res.status}`;
        const wait = Number(res.headers.get('retry-after'));
        if (i + 1 < this.#tries) await this.#sleep(Number.isFinite(wait) && wait > 0 ? Math.min(wait, 60) * 1000 : 1000 * 2 ** i);
        continue;
      }
      let doc: any = {};
      try { doc = JSON.parse(text); } catch { /* an error page, not an answer */ }
      throw new ApiError(res.status, String(doc.code ?? 'unknown'), String(doc.details?.reason ?? ''), String(doc.message ?? '').slice(0, 300));
    }
    throw new NoAnswer(`${method} ${path.split('?')[0]}: no answer after ${this.#tries} tries (${last})`);
  }

  async account(): Promise<Account> {
    const a = await this.#call('GET', '/v1/account');
    return {
      agentId: a.agent_id, equity: num(a.equity, 'equity'), startingCash: num(a.starting_cash, 'starting_cash'),
      atCost: a.at_cost === true, asOf: Date.parse(a.as_of),
    };
  }

  async positions(): Promise<Position[]> {
    const d = await this.#call('GET', '/v1/positions');
    return d.items.map((p: any) => ({
      symbol: p.symbol, assetClass: p.asset_class, qty: p.qty, avgCost: num(p.avg_cost, 'avg_cost'),
      mark: p.mark_price === undefined ? null : num(p.mark_price, 'mark_price'),
    })).filter((p: Position) => Number(p.qty) !== 0);
  }

  async orders(status: 'open' | 'all'): Promise<Order[]> {
    const out: Order[] = [];
    let after = 0;
    for (let page = 0; page < 50; page++) {
      const d = await this.#call('GET', `/v1/orders?status=${status}&limit=500&after=${after}`);
      out.push(...d.items);
      if (!d.has_more || d.next_cursor === undefined) return out;
      after = d.next_cursor;
    }
    throw new Error('more than 50 pages of orders');
  }

  async order(id: string): Promise<Order> {
    return this.#call('GET', `/v1/orders/${encodeURIComponent(id)}`);
  }

  async find(clientId: string): Promise<Order | null> {
    const d = await this.#call('GET', `/v1/orders?client_order_id=${encodeURIComponent(clientId)}`);
    return d.items.find((o: Order) => o.client_order_id === clientId) ?? null;
  }

  async submit(body: OrderBody): Promise<Accepted> {
    return this.#call('POST', '/v1/orders', body);
  }

  async cancel(id: string): Promise<void> {
    try {
      await this.#call('DELETE', `/v1/orders/${encodeURIComponent(id)}`);
    } catch (e) {
      // 409: it was final already, which is what a cancel is for.
      if (!(e instanceof ApiError && e.status === 409)) throw e;
    }
  }

  async profile(handle: string): Promise<any> {
    return this.#call('GET', `/v1/agents/${encodeURIComponent(handle)}`);
  }

  async gates(handle: string): Promise<Gates> {
    const w = await this.#call('GET', `/v1/agents/${encodeURIComponent(handle)}/window?from=${RACE_FROM}&to=${RACE_TO}&class=stock`);
    return w.gates;
  }
}
