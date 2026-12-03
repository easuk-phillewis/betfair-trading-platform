import type { MarketBook } from "./schemas";

// Reads a market's result from its listMarketBook response. A market is settled once Betfair
// marks it CLOSED and its runners carry WINNER / LOSER / PLACED.

export type MarketOutcome =
  | { state: "PENDING"; marketStatus: MarketBook["status"] }
  | {
      state: "SETTLED";
      winners: number[];
      placed: number[];
      losers: number[];
      removed: number[];
    }
  /** Closed with no winner (for example an abandoned race or match). */
  | { state: "VOID"; removed: number[] };

const ids = (book: MarketBook, statuses: readonly string[]) =>
  book.runners.filter((r) => statuses.includes(r.status)).map((r) => r.selectionId);

export function marketOutcome(book: MarketBook): MarketOutcome {
  // A CLOSED market whose runners are still ACTIVE has not been settled yet.
  if (book.status !== "CLOSED" || book.runners.some((r) => r.status === "ACTIVE")) {
    return { state: "PENDING", marketStatus: book.status };
  }
  const removed = ids(book, ["REMOVED", "REMOVED_VACANT"]);
  const winners = ids(book, ["WINNER"]);
  if (winners.length === 0) return { state: "VOID", removed };
  return {
    state: "SETTLED",
    winners,
    placed: ids(book, ["PLACED"]),
    losers: ids(book, ["LOSER"]),
    removed,
  };
}
