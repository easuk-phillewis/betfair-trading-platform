import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../../src/lib/db/prisma";
import type { Tx } from "../../src/lib/db/with-user";
import { localDbUrls, rolledBack } from "../../src/test/db";
import type { MarketFilter } from "../betfair/client";
import { FIXTURES_DIR } from "../betfair/smoke";
import { z } from "zod";
import {
  competitionResultSchema,
  marketBookSchema,
  marketCatalogueSchema,
  type MarketBook,
} from "../betfair/schemas";
import { discoverBetfair, type DiscoveryDeps } from "./discover";

// Discovery against the real schema and triggers, as app_worker, with Betfair answered from the
// recorded fixtures (3 Dec 2026). Every write is rolled back.

const { worker: workerUrl } = localDbUrls();
const NOW = new Date("2026-12-03T10:58:00Z");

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
if (!RACE) throw new Error("racing fixture missing");

/** A fake Betfair that filters the fixtures like the real API would. */
function fakeClient(
  bookOverride: (book: MarketBook) => MarketBook = (b) => b,
): DiscoveryDeps["client"] {
  const inWindow = (start: Date | undefined, filter: MarketFilter) =>
    start !== undefined &&
    (!filter.marketStartTime?.from || start >= new Date(filter.marketStartTime.from)) &&
    (!filter.marketStartTime?.to || start < new Date(filter.marketStartTime.to));
  return {
    listCompetitions: async () => competitions,
    listMarketCatalogue: async ({ filter }) =>
      catalogues.filter(
        (m) =>
          filter.eventTypeIds?.includes(m.eventType?.id ?? "") &&
          inWindow(m.marketStartTime, filter),
      ),
    listMarketBook: async (ids) => books.filter((b) => ids.includes(b.marketId)).map(bookOverride),
  };
}

const deps = (tx: Tx, client: DiscoveryDeps["client"]): DiscoveryDeps => ({
  client,
  db: tx,
  inTransaction: (fn) => fn(tx),
  log: { info: () => {}, warn: () => {} },
  now: () => NOW,
});

async function counts(tx: Tx) {
  const [row] = await tx.$queryRaw<
    { events: number; markets: number; selections: number; history: number; courses: number }[]
  >`
    SELECT
      (SELECT count(DISTINCT m.event_id)::int FROM markets m WHERE m.betfair_market_id = ANY(${MARKET_IDS})) AS events,
      (SELECT count(*)::int FROM markets WHERE betfair_market_id = ANY(${MARKET_IDS})) AS markets,
      (SELECT count(*)::int FROM selections s JOIN markets m ON m.id = s.market_id
        WHERE m.betfair_market_id = ANY(${MARKET_IDS})) AS selections,
      (SELECT count(*)::int FROM selection_status_history h JOIN selections s ON s.id = h.selection_id
        JOIN markets m ON m.id = s.market_id WHERE m.betfair_market_id = ANY(${MARKET_IDS})) AS history,
      (SELECT count(*)::int FROM competitions WHERE sport = 'HORSE_RACING') AS courses`;
  if (!row) throw new Error("no counts");
  return row;
}

describe.skipIf(!workerUrl)("Betfair discovery (local PostgreSQL, app_worker)", () => {
  const worker = createPrismaClient(workerUrl ?? "");
  afterAll(() => worker.$disconnect());

  it("stores matches and races with their selections, and a second run changes nothing", async () => {
    const result = await rolledBack(worker, async (tx) => {
      const first = await discoverBetfair(deps(tx, fakeClient()));
      const afterFirst = await counts(tx);
      const second = await discoverBetfair(deps(tx, fakeClient()));
      const afterSecond = await counts(tx);
      const match = await tx.$queryRaw<{ name: string; competition: string; roles: string[] }[]>`
        SELECT e.name, c.name AS competition,
               array_agg(s.role::text ORDER BY s.sort_priority) AS roles
        FROM events e JOIN competitions c ON c.id = e.competition_id
        JOIN markets m ON m.event_id = e.id JOIN selections s ON s.market_id = m.id
        WHERE e.betfair_event_id = '36348361' GROUP BY e.name, c.name`;
      const race = await tx.$queryRaw<
        { name: string; course: string; enabled: boolean; cloth: number; jockey: string }[]
      >`
        SELECT e.name, c.name AS course, c.is_enabled AS enabled, s.cloth_number AS cloth,
               s.jockey_name AS jockey
        FROM markets m JOIN events e ON e.id = m.event_id JOIN competitions c ON c.id = e.competition_id
        JOIN selections s ON s.market_id = m.id
        WHERE m.betfair_market_id = ${RACE.marketId} AND s.betfair_selection_id = 91656939`;
      const plId = await tx.$queryRaw<{ id: string | null }[]>`
        SELECT betfair_competition_id AS id FROM competitions WHERE sport = 'FOOTBALL' AND name = 'Premier League'`;
      return { first, second, afterFirst, afterSecond, match, race, plId };
    });

    expect(result.first.footballMarkets).toBe(10);
    expect(result.first.racingMarkets).toBe(2);
    expect(result.first.failed).toBe(0);
    expect(result.afterFirst).toMatchObject({ events: 12, markets: 12, selections: 39 });
    expect(result.plId).toEqual([{ id: "10932509" }]);
    expect(result.match).toEqual([
      {
        name: "Tottenham v Fulham",
        competition: "Premier League",
        roles: ["HOME", "AWAY", "DRAW"],
      },
    ]);
    expect(result.race).toEqual([
      {
        name: "11:48 Market Rasen",
        course: "Market Rasen",
        enabled: true,
        cloth: 4,
        jockey: "Tom Broughton",
      },
    ]);

    // Idempotency: nothing created or updated the second time.
    expect(result.afterSecond).toEqual(result.afterFirst);
    expect(result.second).toMatchObject({
      eventsCreated: 0,
      eventsUpdated: 0,
      marketsCreated: 0,
      marketsUpdated: 0,
      selectionsCreated: 0,
      selectionsUpdated: 0,
      racecoursesCreated: 0,
      statusChanges: 0,
      nonRunners: 0,
      failed: 0,
    });
  });

  it("records a non-runner once, with its removal time in the status history", async () => {
    const [book] = books.filter((b) => b.marketId === RACE.marketId);
    const nonRunner = book?.runners[0]?.selectionId;
    if (!nonRunner) throw new Error("fixture missing");
    const removedAt = new Date("2026-12-03T10:30:00Z");
    const withNonRunner = (b: MarketBook): MarketBook =>
      b.marketId !== RACE.marketId
        ? b
        : {
            ...b,
            runners: b.runners.map((r) =>
              r.selectionId === nonRunner ? { ...r, status: "REMOVED", removalDate: removedAt } : r,
            ),
          };

    const result = await rolledBack(worker, async (tx) => {
      await discoverBetfair(deps(tx, fakeClient()));
      const first = await discoverBetfair(deps(tx, fakeClient(withNonRunner)));
      const second = await discoverBetfair(deps(tx, fakeClient(withNonRunner)));
      const history = await tx.$queryRaw<{ status: string; changedAt: Date }[]>`
        SELECT h.status::text, h.changed_at AS "changedAt"
        FROM selection_status_history h JOIN selections s ON s.id = h.selection_id
        JOIN markets m ON m.id = s.market_id
        WHERE m.betfair_market_id = ${RACE.marketId} AND s.betfair_selection_id = ${nonRunner}::bigint
        ORDER BY h.id`;
      return { first, second, history };
    });

    expect(result.first.nonRunners).toBe(1);
    expect(result.second.nonRunners).toBe(0);
    expect(result.history.map((h) => h.status)).toEqual(["ACTIVE", "REMOVED"]);
    expect(result.history[1]?.changedAt).toEqual(removedAt);
  });

  it("marks an abandoned race: market closed, collection stopped, runners void", async () => {
    const abandoned = (b: MarketBook): MarketBook =>
      b.marketId !== RACE.marketId ? b : { ...b, status: "CLOSED" }; // runners stay ACTIVE: no winner was declared

    const result = await rolledBack(worker, async (tx) => {
      await discoverBetfair(deps(tx, fakeClient()));
      const summary = await discoverBetfair(deps(tx, fakeClient(abandoned)));
      const [state] = await tx.$queryRaw<
        {
          event: string;
          market: string;
          collecting: boolean;
          stopped: Date | null;
          statuses: string[];
        }[]
      >`
        SELECT e.status::text AS event, m.status::text AS market, m.is_collecting AS collecting,
               e.collection_stopped_at AS stopped,
               array_agg(DISTINCT s.status::text) AS statuses
        FROM markets m JOIN events e ON e.id = m.event_id JOIN selections s ON s.market_id = m.id
        WHERE m.betfair_market_id = ${RACE.marketId}
        GROUP BY e.status, m.status, m.is_collecting, e.collection_stopped_at`;
      return { summary, state };
    });

    expect(result.summary.voided).toBe(1);
    expect(result.state).toEqual({
      event: "ABANDONED",
      market: "CLOSED",
      collecting: false,
      stopped: NOW,
      statuses: ["VOID"],
    });
  });
});
