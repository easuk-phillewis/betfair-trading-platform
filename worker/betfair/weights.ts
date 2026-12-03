// Betfair "market data request limits": each request may ask for at most 200 weight points.
// Weight = sum of the projection weights per market x number of markets (DC-24).

export const MAX_REQUEST_WEIGHT = 200;

/** listMarketBook price projections we request, and their weights (Betfair documentation). */
export const MARKET_BOOK_PRICE_DATA = ["EX_BEST_OFFERS", "SP_AVAILABLE"] as const;
const PRICE_DATA_WEIGHT = { EX_BEST_OFFERS: 5, SP_AVAILABLE: 3 } as const;
/** Best 3 prices each side (bestPricesDepth 3 keeps EX_BEST_OFFERS at its base weight). */
export const BEST_PRICES_DEPTH = 3;

export const MARKET_BOOK_WEIGHT = MARKET_BOOK_PRICE_DATA.reduce(
  (sum, p) => sum + PRICE_DATA_WEIGHT[p],
  0,
);

/** listMarketCatalogue projections we request, and their weights. */
export const MARKET_CATALOGUE_PROJECTION = [
  "COMPETITION",
  "EVENT",
  "EVENT_TYPE",
  "MARKET_START_TIME",
  "MARKET_DESCRIPTION",
  "RUNNER_DESCRIPTION",
  "RUNNER_METADATA",
] as const;
const CATALOGUE_WEIGHT = { MARKET_DESCRIPTION: 1, RUNNER_METADATA: 1 } as const;

export const MARKET_CATALOGUE_WEIGHT = MARKET_CATALOGUE_PROJECTION.reduce(
  (sum, p) =>
    sum + (p in CATALOGUE_WEIGHT ? CATALOGUE_WEIGHT[p as keyof typeof CATALOGUE_WEIGHT] : 0),
  0,
);

export const maxMarketsPerRequest = (weightPerMarket: number) =>
  Math.max(1, Math.floor(MAX_REQUEST_WEIGHT / Math.max(1, weightPerMarket)));

/** Splits ids into batches that each stay within the weight limit. */
export function chunkByWeight<T>(items: readonly T[], weightPerItem: number): T[][] {
  const size = maxMarketsPerRequest(weightPerItem);
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}
