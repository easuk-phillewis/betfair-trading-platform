import type { BetfairClient } from "../betfair/client";
import { marketOutcome } from "../betfair/results";
import type { MarketBook } from "../betfair/schemas";
import { chunkByWeight, MARKET_BOOK_WEIGHT } from "../betfair/weights";
import { toBookUpdate } from "../discovery/mapping";
import { applyBookUpdate, type InTransaction, type StoreDb } from "../discovery/store";
import {
  errorMessage,
  errorType,
  startingPrices,
  toExchangeRows,
  type CollectionErrorType,
} from "./mapping";
import { collectionInterval, isDue, secondsBetween, type ScheduleSettings } from "./schedule";
import {
  collectableMarkets,
  finishRun,
  insertSnapshot,
  markSettled,
  recordError,
  setMarketStatus,
  setRemoved,
  setSelectionResult,
  startedMarkets,
  startRun,
  stopAtStart,
  storeBsp,
  unsettledMarkets,
  voidActiveSelections,
  type CollectableMarket,
  type RunStatus,
} from "./store";

// Betfair price collector (Implementation Plan Step 1.4; DC-20 to DC-25). Each tick:
//   1. collect: markets due on the schedule get one snapshot each (market_snapshots plus
//      exchange_prices, in one transaction per market), inside one collection_runs row;
//   2. stop: markets that have started stop collecting, and their final pre-start prices go to
//      selection_benchmarks;
//   3. settle (every few minutes): started markets are checked for BSP, status and the result.

export const SETTLEMENT_INTERVAL_MINUTES = 5;

export type CollectorLog = {
  info: (obj: object, msg: string) => void;
  warn: (obj: object, msg: string) => void;
};

export type CollectorDeps = {
  client: Pick<BetfairClient, "listMarketBook">;
  db: StoreDb;
  inTransaction: InTransaction;
  log: CollectorLog;
  now: () => Date;
};

export type CollectionSummary = {
  runId: string;
  status: RunStatus;
  due: number;
  succeeded: number;
  inPlay: number;
  prices: number;
  unknownRunners: number;
  statusChanges: number;
  nonRunners: number;
  voided: number;
  errors: number;
};

const marketStatus = (book: MarketBook) => (book.status === "INACTIVE" ? "SUSPENDED" : book.status);

function runStatus(attempted: number, succeeded: number): RunStatus {
  if (succeeded === attempted) return "SUCCESS";
  return succeeded === 0 ? "FAILED" : "PARTIAL";
}

/** Snapshots every market that is due. Returns null when nothing was due (no run is created). */
export async function collectBetfair(
  deps: CollectorDeps,
  settings: ScheduleSettings,
): Promise<CollectionSummary | null> {
  const now = deps.now();
  const due = (await collectableMarkets(deps.db, now)).filter((m) => isDue(m, now, settings));
  if (due.length === 0) return null;

  const interval = Math.min(
    ...due.map((m) => collectionInterval(secondsBetween(now, m.marketStart), settings)),
  );
  const runId = await startRun(deps.db, now, interval);
  const summary: CollectionSummary = {
    runId,
    status: "SUCCESS",
    due: due.length,
    succeeded: 0,
    inPlay: 0,
    prices: 0,
    unknownRunners: 0,
    statusChanges: 0,
    nonRunners: 0,
    voided: 0,
    errors: 0,
  };
  const messages: string[] = [];
  const fail = async (
    market: CollectableMarket | null,
    error: unknown,
    type: CollectionErrorType = errorType(error),
  ) => {
    summary.errors += 1;
    const message = errorMessage(error);
    if (messages.length < 5) messages.push(message);
    await recordError(deps.db, {
      runId,
      marketId: market?.marketId ?? null,
      type,
      message,
      at: deps.now(),
    });
  };

  let delayedWarned = false;
  for (const chunk of chunkByWeight(due, MARKET_BOOK_WEIGHT)) {
    let books: MarketBook[];
    try {
      books = await deps.client.listMarketBook(chunk.map((m) => m.betfairMarketId));
    } catch (error) {
      await fail(null, error);
      continue;
    }
    const observedAt = deps.now();
    const byId = new Map(books.map((b) => [b.marketId, b]));

    for (const market of chunk) {
      const book = byId.get(market.betfairMarketId);
      if (!book) {
        await fail(
          market,
          new Error(`no market book returned for ${market.betfairMarketId}`),
          "NO_DATA",
        );
        continue;
      }
      if (book.isMarketDataDelayed && !delayedWarned) {
        delayedWarned = true;
        deps.log.warn({}, "Betfair market data is delayed: check the app key (DC-20)");
      }
      if (book.inplay) {
        // Started before its scheduled time: no pre-start prices to take. Stopped below.
        summary.inPlay += 1;
        continue;
      }
      try {
        const result = await deps.inTransaction(async (tx) => {
          const snapshot = await insertSnapshot(tx, {
            marketId: market.marketId,
            runId,
            observedAt,
            secondsToStart: secondsBetween(observedAt, market.marketStart),
            marketStatus: marketStatus(book),
            totalMatched: book.totalMatched ?? null,
            rows: toExchangeRows(book),
          });
          const update = await applyBookUpdate(tx, toBookUpdate(book), market.sport, observedAt);
          return { snapshot, update };
        });
        summary.succeeded += 1;
        summary.prices += result.snapshot.prices;
        summary.unknownRunners += result.snapshot.unknownRunners;
        summary.statusChanges += Number(result.update.statusChanged);
        summary.nonRunners += result.update.nonRunners;
        summary.voided += Number(result.update.voided);
      } catch (error) {
        await fail(market, error);
      }
    }
  }

  const attempted = due.length - summary.inPlay;
  summary.status = runStatus(attempted, summary.succeeded);
  await finishRun(deps.db, runId, {
    status: summary.status,
    finishedAt: deps.now(),
    attempted,
    succeeded: summary.succeeded,
    errorSummary: messages.length > 0 ? messages.join("; ") : null,
  });
  return summary;
}

/** Stops collecting started markets and records their final pre-start prices. */
export async function stopStartedMarkets(
  deps: CollectorDeps,
): Promise<{ stopped: number; benchmarks: number }> {
  const now = deps.now();
  const totals = { stopped: 0, benchmarks: 0 };
  for (const market of await startedMarkets(deps.db, now)) {
    const result = await deps.inTransaction((tx) => stopAtStart(tx, market, now));
    totals.stopped += Number(result.stopped);
    totals.benchmarks += result.benchmarks;
  }
  return totals;
}

export type SettlementSummary = {
  checked: number;
  settled: number;
  voided: number;
  pending: number;
  missing: number;
  bspStored: number;
  statusChanges: number;
};

/** Reads started markets' books for status changes, BSP and the final result (DC-25). */
export async function settleBetfair(deps: CollectorDeps): Promise<SettlementSummary> {
  const now = deps.now();
  const summary: SettlementSummary = {
    checked: 0,
    settled: 0,
    voided: 0,
    pending: 0,
    missing: 0,
    bspStored: 0,
    statusChanges: 0,
  };
  const markets = await unsettledMarkets(deps.db, now);
  if (markets.length === 0) return summary;

  const books = new Map(
    (await deps.client.listMarketBook(markets.map((m) => m.betfairMarketId))).map((b) => [
      b.marketId,
      b,
    ]),
  );
  for (const market of markets) {
    const book = books.get(market.betfairMarketId);
    if (!book) {
      summary.missing += 1;
      continue;
    }
    summary.checked += 1;
    const outcome = marketOutcome(book);
    const at = deps.now();
    await deps.inTransaction(async (tx) => {
      summary.bspStored += await storeBsp(tx, market.marketId, startingPrices(book), at);
      await setRemoved(tx, market.marketId, toBookUpdate(book).removed, at);
      if (outcome.state === "PENDING") {
        summary.pending += 1;
        summary.statusChanges += Number(
          await setMarketStatus(tx, market.marketId, marketStatus(book), at),
        );
      } else if (outcome.state === "SETTLED") {
        summary.settled += 1;
        await setSelectionResult(tx, market.marketId, outcome.winners, "WINNER", at);
        await setSelectionResult(
          tx,
          market.marketId,
          [...outcome.losers, ...outcome.placed],
          "LOSER",
          at,
        );
        await markSettled(tx, market.marketId, "COMPLETED", at);
      } else {
        summary.voided += 1;
        await voidActiveSelections(tx, market.marketId, at);
        await markSettled(tx, market.marketId, "ABANDONED", at);
      }
    });
  }
  return summary;
}

export type BetfairCollector = {
  /** One tick: collect what is due, stop started markets, settle every few minutes. */
  runTick(settings: ScheduleSettings): Promise<void>;
};

const isEmpty = (counts: object) => Object.values(counts).every((v) => v === 0);

export function createBetfairCollector(deps: CollectorDeps): BetfairCollector {
  let lastSettlementSlot: number | undefined;
  return {
    async runTick(settings) {
      const collected = await collectBetfair(deps, settings);
      if (collected) deps.log.info(collected, "betfair collection run");

      const stopped = await stopStartedMarkets(deps);
      if (!isEmpty(stopped)) deps.log.info(stopped, "betfair markets stopped at the start");

      const slot = Math.floor(deps.now().getTime() / (SETTLEMENT_INTERVAL_MINUTES * 60_000));
      if (slot !== lastSettlementSlot) {
        const settled = await settleBetfair(deps);
        lastSettlementSlot = slot;
        if (!isEmpty(settled)) deps.log.info(settled, "betfair results checked");
      }
    },
  };
}
