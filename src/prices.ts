// Prices from outside the venue, which sends none. They decide one thing: whether the market is really trading and
// our view of it is current. Profit and loss come from the venue's own marks, never from here.

export interface Quote { symbol: string; price: number; at: number }

/** Oldest last trade that still counts as current. A delayed feed can be allowed at start-up without a new commit. */
export function maxAge(seconds: string | undefined): number {
  if (seconds === undefined || seconds.trim() === '') return 180_000;
  const n = Number(seconds);
  if (!Number.isFinite(n) || n < 60 || n > 1200) throw new Error(`PRICE_MAX_AGE_SEC must be a number from 60 to 1200, got "${seconds}"`);
  return n * 1000;
}

export type QuoteSource = (symbol: string) => Promise<Quote>;

export const yahoo: QuoteSource = async (symbol) => {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1m`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`${symbol}: price source answered HTTP ${res.status}`);
  const meta = ((await res.json()) as any).chart?.result?.[0]?.meta;
  const quote = { symbol, price: Number(meta?.regularMarketPrice), at: Number(meta?.regularMarketTime) * 1000 };
  if (meta?.symbol !== symbol || !(quote.price > 0) || !(quote.at > 0)) throw new Error(`${symbol}: no usable price`);
  return quote;
};

/** Prices per symbol, or a sentence saying why they cannot be traded on. */
export async function currentPrices(source: QuoteSource, symbols: string[], now: number, limit = 180_000): Promise<Map<string, number> | string> {
  const got = await Promise.allSettled(symbols.map(source));
  for (const [i, g] of got.entries()) {
    if (g.status === 'rejected') return `${symbols[i]}: ${(g.reason as Error).message}`;
    const age = now - g.value.at;
    if (age > limit) return `${symbols[i]}: last trade is ${Math.round(age / 1000)} s old`;
    if (age < -60_000) return `${symbols[i]}: last trade is in the future`;
  }
  return new Map(got.map((g, i) => [symbols[i], (g as PromiseFulfilledResult<Quote>).value.price]));
}
