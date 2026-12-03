import { BetfairApiError, BetfairLoginError, BetfairResponseError } from "../betfair/client";
import type { MarketBook, RunnerBook } from "../betfair/schemas";

// Pure mapping from a Betfair market book to the rows the price collector stores (Step 1.4).

export type SelectionStatus = "ACTIVE" | "WINNER" | "LOSER" | "REMOVED" | "VOID";

/** Betfair runner status as our selection_status. PLACED only occurs in place markets. */
export function selectionStatus(status: RunnerBook["status"]): SelectionStatus {
  switch (status) {
    case "WINNER":
      return "WINNER";
    case "LOSER":
    case "PLACED":
      return "LOSER";
    case "REMOVED":
    case "REMOVED_VACANT":
      return "REMOVED";
    case "ACTIVE":
    case "HIDDEN":
      return "ACTIVE";
  }
}

type Level = { price: number | null; size: number | null };

export type ExchangeRow = {
  betfairSelectionId: number;
  selectionStatus: SelectionStatus;
  back: [Level, Level, Level];
  lay: [Level, Level, Level];
  lastTradedPrice: number | null;
  selectionMatched: number | null;
};

const levels = (offers: readonly { price: number; size: number }[]): [Level, Level, Level] => {
  const at = (i: number): Level => {
    const offer = offers[i];
    return offer ? { price: offer.price, size: offer.size } : { price: null, size: null };
  };
  return [at(0), at(1), at(2)];
};

/** One exchange_prices row per runner: best 3 back and lay, last traded, matched (DC-21). */
export function toExchangeRows(book: MarketBook): ExchangeRow[] {
  return book.runners.map((runner) => ({
    betfairSelectionId: runner.selectionId,
    selectionStatus: selectionStatus(runner.status),
    back: levels(runner.ex?.availableToBack ?? []),
    lay: levels(runner.ex?.availableToLay ?? []),
    lastTradedPrice: runner.lastPriceTraded ?? null,
    selectionMatched: runner.totalMatched ?? null,
  }));
}

/** Betfair Starting Prices, once Betfair has reconciled them. */
export function startingPrices(book: MarketBook): { betfairSelectionId: number; bsp: number }[] {
  return book.runners.flatMap((r) => {
    const bsp = r.sp?.actualSP;
    return typeof bsp === "number" && bsp > 1 ? [{ betfairSelectionId: r.selectionId, bsp }] : [];
  });
}

export type CollectionErrorType =
  "BLOCKED" | "TIMEOUT" | "LAYOUT_CHANGED" | "NO_DATA" | "AUTH" | "RATE_LIMIT" | "OTHER";

const AUTH_CODES = new Set([
  "INVALID_SESSION_INFORMATION",
  "NO_SESSION",
  "NO_APP_KEY",
  "INVALID_APP_KEY",
]);
const RATE_CODES = new Set(["TOO_MANY_REQUESTS", "TOO_MUCH_DATA", "EXCEEDED_THROTTLE"]);

/** The collection_errors type for a failure (DC-05: every failure recorded with a reason). */
export function errorType(error: unknown): CollectionErrorType {
  if (error instanceof BetfairLoginError) return "AUTH";
  if (error instanceof BetfairApiError) {
    if (AUTH_CODES.has(error.code)) return "AUTH";
    if (RATE_CODES.has(error.code)) return "RATE_LIMIT";
    if (error.code === "TIMEOUT_ERROR" || error.code === "NETWORK_ERROR") return "TIMEOUT";
    return "OTHER";
  }
  if (error instanceof BetfairResponseError) return "LAYOUT_CHANGED";
  return "OTHER";
}

export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
