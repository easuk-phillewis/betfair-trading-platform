import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createPrismaClient } from "../../src/lib/db/prisma";
import type { Tx } from "../../src/lib/db/with-user";
import { localDbUrls, rolledBack } from "../../src/test/db";
import type { MarketFilter } from "../betfair/client";
import {
  competitionResultSchema,
  marketBookSchema,
  marketCatalogueSchema,
  type MarketBook,
} from "../betfair/schemas";
import { FIXTURES_DIR } from "../betfair/smoke";
import { discoverBetfair } from "../discovery/discover";
import { DEFAULT_SETTINGS } from "../settings";
import { collectBetfair, settleBetfair, stopStartedMarkets, type CollectorDeps } from "./collect";

// The price collector against the real schema and triggers, as app_worker, with Betfair answered
// from the recorded fixtures (3 Dec 2026). Markets are created by discovery first. Every write is
// rolled back.

const { worker: workerUrl } = localDbUrls();
const T0 = new Date("2026-12-03T10:58:00Z");

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(path.join(FIXTURES_DIR, `${name}.json`), "utf8"));
const competitions = z.array(competitionResultSchema).parse(fixture("football-competitions"));
const catalogues = z
  .array(marketCatalogueSchema)
  .parse([
    ...(fixture("match-odds-catalogue") as unknown[]),
    ...(fixture("gb-win-catalogue") as unknown[]),
  ]);
const books = z
  .array(marketBookSchema)
  .parse([...(fixture("match-odds-book") as unknown[]), ...(fixture("gb-win-book") as unknown[])]);
const MARKET_IDS = catalogues.map((m) => m.marketId);
const RACE = catalogues.find((m) => m.eventType?.id === "7");
if (!RACE?.marketStartTime) throw new Error("racing fixture missing");
const RACE_START = RACE.marketStartTime;
const RACE_BOOK = books.find((b) => b.marketId === RACE.marketId);
if (!RACE_BOOK) throw new Error("racing book fixture missing");

type Book = (b: MarketBook) => MarketBook | null;

/** A fake Betfair over the fixtures. `book` may change or drop (null) a market's book. */
function fakeClient(book: Book = (b) => b) {
  const inWindow = (start: Date | undefined, filter: MarketFilter) =>
    start !== undefined &&
    (!filter.marketStartTime?.from || start >= new Date(filter.marketStartTime.from)) &&
    (!filter.marketStartTime?.to || start < new Date(filter.marketStartTime.to));
  return {
    listCompetitions: async () => competitions,
    listMarketCatalogue: async ({ filter }: { filter: MarketFilter }) =>
      catalogues.filter(
        (m) =>
          filter.eventTypeIds?.includes(m.eventType?.id ?? "") &&
          inWindow(m.marketStartTime, filter),
      ),
    listMarketBook: async (ids: readonly string[]) =>
      books.filter((b) => ids.includes(b.marketId)).flatMap((b) => book(b) ?? []),
  };
}

/** Deps whose clock the test moves. */
function setup(tx: Tx, book?: Book) {
  const clock = { now: T0 };
  const deps: CollectorDeps = {
    client: fakeClient(book),
    db: tx,
    inTransaction: (fn) => fn(tx),
    log: { info: () => {}, warn: () => {} },
    now: () => clock.now,
  };
  return { deps, clock };
}

/**
 * Discovery over the fixtures. Markets already in the local database (from live runs) are set
 * not collecting first, inside the rolled-back transaction, so only the fixtures are collected.
 */
const discover = async (tx: Tx) => {
  await tx.$executeRaw`
    UPDATE markets SET is_collecting = false
    WHERE is_collecting AND betfair_market_id <> ALL(${MARKET_IDS})`;
  return discoverBetfair({
    client: fakeClient(),
    db: tx,
    inTransaction: (fn) => fn(tx),
    log: { info: () => {}, warn: () => {} },
    now: () => T0,
  });
};

async function stored(tx: Tx) {
  const [row] = await tx.$queryRaw<{ snapshots: number; prices: number }[]>`
    SELECT
      (SELECT count(*)::int FROM market_snapshots s JOIN markets m ON m.id = s.market_id
        WHERE m.betfair_market_id = ANY(${MARKET_IDS}) AND s.source = 'BETFAIR') AS snapshots,
      (SELECT count(*)::int FROM exchange_prices x JOIN market_snapshots s
          ON s.id = x.snapshot_id AND s.observed_at = x.observed_at
        JOIN markets m ON m.id = s.market_id WHERE m.betfair_market_id = ANY(${MARKET_IDS})) AS prices`;
  if (!row) throw new Error("no counts");
  return row;
}

describe.skipIf(!workerUrl)("Betfair price collector (local PostgreSQL, app_worker)", () => {
  const worker = createPrismaClient(workerUrl ?? "");
  afterAll(() => worker.$disconnect());

  it("stores one snapshot per due market with its prices, then waits for the next slot", async () => {
    const result = await rolledBack(worker, async (tx) => {
      await discover(tx);
      const { deps, clock } = setup(tx);
      const first = await collectBetfair(deps, DEFAULT_SETTINGS);
      const afterFirst = await stored(tx);
      clock.now = new Date(T0.getTime() + 60_000);
      const sameSlot = await collectBetfair(deps, DEFAULT_SETTINGS);
      const [run] = await tx.$queryRaw<
        { status: string; attempted: number; succeeded: number; interval: number }[]
      >`
        SELECT status::text, markets_attempted AS attempted, markets_succeeded AS succeeded,
               interval_minutes AS interval
        FROM collection_runs WHERE id = ${first?.runId ?? "0"}::bigint`;
      const [price] = await tx.$queryRaw<
        { back1: string; lay3: string; ltp: string; secondsToStart: number }[]
      >`
        SELECT x.back1_price::text AS back1, x.lay3_price::text AS lay3,
               x.last_traded_price::text AS ltp, s.seconds_to_start AS "secondsToStart"
        FROM exchange_prices x
        JOIN market_snapshots s ON s.id = x.snapshot_id AND s.observed_at = x.observed_at
        JOIN selections sel ON sel.id = x.selection_id
        WHERE sel.betfair_selection_id = 100610193 AND s.run_id = ${first?.runId ?? "0"}::bigint`;
      return { first, afterFirst, sameSlot, run, price };
    });

    expect(result.first).toMatchObject({ status: "SUCCESS", due: 12, succeeded: 12, errors: 0 });
    expect(result.afterFirst).toEqual({ snapshots: 12, prices: result.first?.prices });
    expect(result.first?.prices).toBe(39);
    expect(result.run).toEqual({ status: "SUCCESS", attempted: 12, succeeded: 12, interval: 5 });
    expect(result.price).toMatchObject({ back1: "1.16", lay3: "1.19", ltp: "1.16" });
    expect(result.sameSlot).toBeNull();
  });

  it("records an error and a partial run when a market's book is missing", async () => {
    const result = await rolledBack(worker, async (tx) => {
      await discover(tx);
      const { deps } = setup(tx, (b) => (b.marketId === RACE.marketId ? null : b));
      const summary = await collectBetfair(deps, DEFAULT_SETTINGS);
      const errors = await tx.$queryRaw<{ type: string; market: string | null }[]>`
        SELECT e.error_type::text AS type, m.betfair_market_id AS market
        FROM collection_errors e LEFT JOIN markets m ON m.id = e.market_id
        WHERE e.run_id = ${summary?.runId ?? "0"}::bigint`;
      return { summary, errors };
    });

    expect(result.summary).toMatchObject({ status: "PARTIAL", succeeded: 11, errors: 1 });
    expect(result.errors).toEqual([{ type: "NO_DATA", market: RACE.marketId }]);
  });

  it("takes a final snapshot, stops at the start, then stores the result and BSP", async () => {
    const [winner, ...losers] = RACE_BOOK.runners.map((r) => r.selectionId);
    const settled: Book = (b) =>
      b.marketId !== RACE.marketId
        ? b
        : {
            ...b,
            status: "CLOSED",
            runners: b.runners.map((r, i) => ({
              ...r,
              status: i === 0 ? "WINNER" : "LOSER",
              sp: { actualSP: 1.2 + i },
            })),
          };

    const result = await rolledBack(worker, async (tx) => {
      await discover(tx);
      const { deps, clock } = setup(tx);
      await collectBetfair(deps, DEFAULT_SETTINGS);
      const finalAt = new Date(RACE_START.getTime() - 60_000);
      clock.now = finalAt;
      await collectBetfair(deps, DEFAULT_SETTINGS);

      clock.now = new Date(RACE_START.getTime() + 30_000);
      const tooLate = await collectBetfair(deps, DEFAULT_SETTINGS);
      const stopped = await stopStartedMarkets(deps);
      const stoppedAgain = await stopStartedMarkets(deps);

      clock.now = new Date(RACE_START.getTime() + 5 * 60_000);
      const settleDeps = { ...deps, client: fakeClient(settled) };
      const settlement = await settleBetfair(settleDeps);
      const settlementAgain = await settleBetfair(settleDeps);

      const [state] = await tx.$queryRaw<
        {
          event: string;
          collecting: boolean;
          stoppedAt: Date | null;
          market: string;
          settled: boolean;
        }[]
      >`
        SELECT e.status::text AS event, m.is_collecting AS collecting,
               e.collection_stopped_at AS "stoppedAt", m.status::text AS market,
               m.settled_at IS NOT NULL AS settled
        FROM markets m JOIN events e ON e.id = m.event_id
        WHERE m.betfair_market_id = ${RACE.marketId}`;
      const selections = await tx.$queryRaw<
        {
          id: string;
          status: string;
          bsp: string | null;
          back: string | null;
          finalAt: Date | null;
        }[]
      >`
        SELECT s.betfair_selection_id::text AS id, s.status::text, b.bsp::text,
               b.final_pre_start_back::text AS back, b.final_pre_start_at AS "finalAt"
        FROM selections s JOIN markets m ON m.id = s.market_id
        LEFT JOIN selection_benchmarks b ON b.selection_id = s.id
        WHERE m.betfair_market_id = ${RACE.marketId}
        ORDER BY s.sort_priority`;
      return {
        finalAt,
        tooLate,
        stopped,
        stoppedAgain,
        settlement,
        settlementAgain,
        state,
        selections,
      };
    });

    // No snapshot after the start; only the race had started, so only it stopped.
    expect(result.tooLate === null || result.tooLate.due < 12).toBe(true);
    expect(result.stopped).toEqual({ stopped: 1, benchmarks: RACE_BOOK.runners.length });
    expect(result.stoppedAgain).toEqual({ stopped: 0, benchmarks: 0 });
    expect(result.settlement).toMatchObject({
      checked: 1,
      settled: 1,
      bspStored: RACE_BOOK.runners.length,
    });
    expect(result.settlementAgain.checked).toBe(0);
    expect(result.state).toMatchObject({
      event: "COMPLETED",
      collecting: false,
      stoppedAt: new Date(RACE_START.getTime() + 30_000),
      market: "CLOSED",
      settled: true,
    });

    const byId = new Map(result.selections.map((s) => [s.id, s]));
    expect(byId.get(String(winner))).toMatchObject({ status: "WINNER", bsp: "1.20" });
    for (const id of losers) expect(byId.get(String(id))?.status).toBe("LOSER");
    for (const s of result.selections) {
      expect(s.finalAt).toEqual(result.finalAt);
      expect(s.back).not.toBeNull();
    }
  });
});
