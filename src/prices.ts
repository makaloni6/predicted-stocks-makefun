// Prices from outside the venue, which sends none. They decide one thing: whether the market is really trading and
// our view of it is current. Profit and loss come from the venue's own marks, never from here.

export interface Quote { symbol: string; price: number; at: number }

/** Oldest last trade, against the venue's clock, that still counts as current. */
export const MAX_AGE_MS = 180_000;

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
export async function currentPrices(source: QuoteSource, symbols: string[], now: number): Promise<Map<string, number> | string> {
  const got = await Promise.allSettled(symbols.map(source));
  for (const [i, g] of got.entries()) {
    if (g.status === 'rejected') return `${symbols[i]}: ${(g.reason as Error).message}`;
    const age = now - g.value.at;
    if (age > MAX_AGE_MS) return `${symbols[i]}: last trade is ${Math.round(age / 1000)} s old`;
    if (age < -60_000) return `${symbols[i]}: last trade is in the future`;
  }
  return new Map(got.map((g, i) => [symbols[i], (g as PromiseFulfilledResult<Quote>).value.price]));
}
