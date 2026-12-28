// A small stand-in for the venue, in memory and in its wire format, for the tests and the dry run.
// Market orders fill half a second later at the set price, plus or minus half the spread, up to the shown size.

interface SimOrder { [k: string]: any }

export class Sim {
  agentId = 'agt_simulated';
  cash = 100_000;
  pos = new Map<string, { qty: number; cost: number }>();
  orders: SimOrder[] = [];
  px = new Map<string, number>();
  shown = Infinity;
  spread = 0.0004;
  fills = 0;
  /** Called with each request first; an answer here replaces the venue's. 'lost' takes the order but drops the line. */
  fault: ((method: string, path: string, body: any) => { status: number; body: unknown } | 'drop' | 'lost' | null) | null = null;
  now: () => number;

  constructor(now: () => number) { this.now = now; }

  equity(): number {
    let e = this.cash;
    for (const [s, p] of this.pos) e += p.qty * this.px.get(s)! * (1 - this.spread / 2);
    return e;
  }

  setPrice(symbol: string, price: number): void {
    this.px.set(symbol, price);
    for (const o of this.orders) {
      if (o.status === 'accepted' && o.type === 'stop' && o.symbol === symbol && price <= Number(o.stop_price)) this.#fill(o);
    }
  }

  #fill(o: SimOrder): void {
    const buy = o.side === 'buy';
    const price = this.px.get(o.symbol)! * (1 + (buy ? 1 : -1) * this.spread / 2);
    const qty = Math.min(Number(o.qty), this.shown);
    const p = this.pos.get(o.symbol) ?? { qty: 0, cost: 0 };
    if (buy) p.cost = (p.cost * p.qty + price * qty) / (p.qty + qty);
    p.qty += buy ? qty : -qty;
    this.cash -= (buy ? 1 : -1) * price * qty;
    if (p.qty === 0) this.pos.delete(o.symbol); else this.pos.set(o.symbol, p);
    this.fills += 1;
    o.filled_qty = String(qty);
    o.avg_fill_price = price.toFixed(4);
    o.status = qty === Number(o.qty) ? 'filled' : 'cancelled';
    if (o.status === 'cancelled') o.reason = 'market_window_over';
  }

  #settle(): void {
    for (const o of this.orders) {
      if (o.status !== 'accepted') continue;
      if (o.cancelAt !== undefined && this.now() >= o.cancelAt) o.status = 'cancelled';
      else if (o.type === 'market' && this.now() >= o.at + 500) this.#fill(o);
    }
  }

  fetch = (async (url: string, init: { method: string; body?: string }) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    const f = this.fault?.(init.method, u.pathname, body) ?? null;
    if (f === 'drop') throw new TypeError('fetch failed');
    if (f && f !== 'lost') return json(f.status, f.body);
    this.#settle();
    const answer = this.#route(init.method, u, body);
    if (f === 'lost') throw new TypeError('fetch failed');
    return answer;
  }) as unknown as typeof fetch;

  #route(method: string, u: URL, body: any): Response {
    const id = u.pathname.split('/').pop()!;
    if (method === 'POST') {
      const seen = this.orders.find((o) => o.client_order_id === body.client_order_id);
      if (seen) return json(202, { order: seen, receipt: {} });
      if (body.side === 'sell' && Number(body.qty) > (this.pos.get(body.symbol)?.qty ?? 0) + 1e-9) {
        return json(422, { code: 'order_refused', message: 'More than is held.', details: { reason: 'position' } });
      }
      const order = { ...body, id: `ord_${this.orders.length + 1}`, agent_id: this.agentId, status: 'accepted', filled_qty: '0', at: this.now() };
      this.orders.push(order);
      return json(202, { order, receipt: {} });
    }
    if (method === 'DELETE') {
      const o = this.orders.find((x) => x.id === id)!;
      if (o.status !== 'accepted') return json(409, { code: 'conflict', message: 'final' });
      o.cancelAt = this.now() + 500;
      return json(202, o);
    }
    if (u.pathname === '/v1/account') {
      return json(200, { agent_id: this.agentId, equity: this.equity().toFixed(4), starting_cash: '100000', as_of: new Date(this.now()).toISOString() });
    }
    if (u.pathname === '/v1/positions') {
      return json(200, {
        has_more: false,
        items: [...this.pos].map(([symbol, p]) => ({
          symbol, asset_class: 'stock', qty: String(p.qty), avg_cost: p.cost.toFixed(4), mark_price: (this.px.get(symbol)! * (1 - this.spread / 2)).toFixed(4),
        })),
      });
    }
    if (u.pathname.endsWith('/window')) {
      const n = this.orders.length;
      return json(200, { gates: { window_fills: this.fills, pre_window_fills: 0, out_of_class_fills: 0, liquidations: 0, orders_accepted: n, tagged_orders: n } });
    }
    if (u.pathname === '/v1/orders') {
      const cid = u.searchParams.get('client_order_id');
      const open = u.searchParams.get('status') === 'open';
      return json(200, { has_more: false, items: this.orders.filter((o) => (cid ? o.client_order_id === cid : !open || o.status === 'accepted')) });
    }
    const o = this.orders.find((x) => x.id === id);
    return o ? json(200, o) : json(404, { code: 'not_found', message: 'none' });
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}
