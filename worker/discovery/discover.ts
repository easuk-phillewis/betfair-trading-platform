import type { BetfairClient } from "../betfair/client";
import {
  EVENT_TYPE_FOOTBALL,
  EVENT_TYPE_HORSE_RACING,
  type MarketCatalogue,
} from "../betfair/schemas";
import {
  toBookUpdate,
  toDiscoveredMarket,
  matchBetfairCompetition,
  type DiscoveredMarket,
} from "./mapping";
import {
  applyBookUpdate,
  enabledFootballCompetitions,
  racecourse,
  setBetfairCompetitionId,
  storeMarket,
  upcomingBetfairMarkets,
  type InTransaction,
  type StoreDb,
} from "./store";

// Fixture discovery, Betfair side (Implementation Plan Step 1.3, FD-01 and FD-02). Runs at
// start-up and then daily. Football: Match Odds for every enabled competition. Racing: the WIN
// market of every GB race, creating racecourse competitions (enabled) on first sight. Then the
// market books of all upcoming markets are read for status changes, non-runners and abandonments.

export const DISCOVERY_DAYS = 7;
const DAY_MS = 24 * 60 * 60_000;

export type DiscoveryLog = {
  info: (obj: object, msg: string) => void;
  warn: (obj: object, msg: string) => void;
};

export type DiscoveryDeps = {
  client: Pick<BetfairClient, "listCompetitions" | "listMarketCatalogue" | "listMarketBook">;
  db: StoreDb;
  inTransaction: InTransaction;
  log: DiscoveryLog;
  now: () => Date;
  days?: number;
};

export type DiscoverySummary = {
  footballMarkets: number;
  racingMarkets: number;
  racecoursesCreated: number;
  disabledCourseMarkets: number;
  eventsCreated: number;
  eventsUpdated: number;
  marketsCreated: number;
  marketsUpdated: number;
  selectionsCreated: number;
  selectionsUpdated: number;
  skipped: number;
  failed: number;
  booksChecked: number;
  statusChanges: number;
  nonRunners: number;
  voided: number;
};

const emptySummary = (): DiscoverySummary => ({
  footballMarkets: 0,
  racingMarkets: 0,
  racecoursesCreated: 0,
  disabledCourseMarkets: 0,
  eventsCreated: 0,
  eventsUpdated: 0,
  marketsCreated: 0,
  marketsUpdated: 0,
  selectionsCreated: 0,
  selectionsUpdated: 0,
  skipped: 0,
  failed: 0,
  booksChecked: 0,
  statusChanges: 0,
  nonRunners: 0,
  voided: 0,
});

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function footballCatalogue(deps: DiscoveryDeps, from: Date, to: Date) {
  const competitions = await enabledFootballCompetitions(deps.db);
  const missing = competitions.filter((c) => !c.betfairCompetitionId);
  if (missing.length > 0) {
    const betfair = await deps.client.listCompetitions({ eventTypeIds: [EVENT_TYPE_FOOTBALL] });
    for (const competition of missing) {
      const match = matchBetfairCompetition(competition.name, betfair);
      if (!match) {
        deps.log.warn({ competition: competition.name }, "no Betfair competition found");
        continue;
      }
      await setBetfairCompetitionId(deps.db, competition.id, match.competition.id);
      competition.betfairCompetitionId = match.competition.id;
    }
  }

  const byBetfairId = new Map(
    competitions.flatMap((c) =>
      c.betfairCompetitionId ? [[c.betfairCompetitionId, c.id] as const] : [],
    ),
  );
  if (byBetfairId.size === 0) return [];
  const catalogue = await deps.client.listMarketCatalogue({
    filter: {
      eventTypeIds: [EVENT_TYPE_FOOTBALL],
      competitionIds: [...byBetfairId.keys()],
      marketTypeCodes: ["MATCH_ODDS"],
      marketStartTime: { from: from.toISOString(), to: to.toISOString() },
    },
  });
  return catalogue.map((market) => ({
    market,
    competitionId: byBetfairId.get(market.competition?.id ?? "") ?? null,
  }));
}

/** One request per day keeps each well under the 100-market catalogue limit. */
async function racingCatalogue(deps: DiscoveryDeps, from: Date, days: number) {
  const markets: MarketCatalogue[] = [];
  for (let day = 0; day < days; day += 1) {
    const start = new Date(from.getTime() + day * DAY_MS);
    const end = new Date(start.getTime() + DAY_MS);
    markets.push(
      ...(await deps.client.listMarketCatalogue({
        filter: {
          eventTypeIds: [EVENT_TYPE_HORSE_RACING],
          marketCountries: ["GB"],
          marketTypeCodes: ["WIN"],
          marketStartTime: { from: start.toISOString(), to: end.toISOString() },
        },
      })),
    );
  }
  return markets;
}

async function store(
  deps: DiscoveryDeps,
  summary: DiscoverySummary,
  market: DiscoveredMarket & { competitionId: string },
) {
  try {
    const result = await deps.inTransaction((tx) => storeMarket(tx, market));
    summary.eventsCreated += Number(result.eventCreated);
    summary.eventsUpdated += Number(result.eventUpdated);
    summary.marketsCreated += Number(result.marketCreated);
    summary.marketsUpdated += Number(result.marketUpdated);
    summary.selectionsCreated += result.selectionsCreated;
    summary.selectionsUpdated += result.selectionsUpdated;
  } catch (error) {
    summary.failed += 1;
    deps.log.warn({ marketId: market.betfairMarketId, error: message(error) }, "market not stored");
  }
}

export async function discoverBetfair(deps: DiscoveryDeps): Promise<DiscoverySummary> {
  const summary = emptySummary();
  const now = deps.now();
  const days = deps.days ?? DISCOVERY_DAYS;
  const to = new Date(now.getTime() + days * DAY_MS);

  // Football
  for (const { market, competitionId } of await footballCatalogue(deps, now, to)) {
    const mapped = toDiscoveredMarket(market, "FOOTBALL", competitionId);
    if ("skipped" in mapped || !mapped.market.competitionId) {
      summary.skipped += 1;
      continue;
    }
    summary.footballMarkets += 1;
    await store(deps, summary, { ...mapped.market, competitionId: mapped.market.competitionId });
  }

  // Racing
  const courses = new Map<string, { id: string; isEnabled: boolean }>();
  for (const market of await racingCatalogue(deps, now, days)) {
    const mapped = toDiscoveredMarket(market, "HORSE_RACING", null);
    if ("skipped" in mapped || !mapped.market.venue) {
      summary.skipped += 1;
      continue;
    }
    const venue = mapped.market.venue;
    let course = courses.get(venue);
    if (!course) {
      const found = await racecourse(deps.db, venue);
      if (found.created) {
        summary.racecoursesCreated += 1;
        deps.log.info({ venue }, "new racecourse added (enabled)");
      }
      course = found;
      courses.set(venue, course);
    }
    if (!course.isEnabled) {
      summary.disabledCourseMarkets += 1;
      continue;
    }
    summary.racingMarkets += 1;
    await store(deps, summary, { ...mapped.market, competitionId: course.id });
  }

  // Status changes, non-runners and abandonments for everything upcoming.
  const upcoming = await upcomingBetfairMarkets(deps.db, now, to);
  const sportById = new Map(upcoming.map((m) => [m.betfairMarketId, m.sport]));
  const books = upcoming.length > 0 ? await deps.client.listMarketBook([...sportById.keys()]) : [];
  for (const book of books) {
    const sport = sportById.get(book.marketId);
    if (!sport) continue;
    summary.booksChecked += 1;
    try {
      const result = await deps.inTransaction((tx) =>
        applyBookUpdate(tx, toBookUpdate(book), sport, now),
      );
      summary.statusChanges += Number(result.statusChanged);
      summary.nonRunners += result.nonRunners;
      summary.voided += Number(result.voided);
      if (result.voided)
        deps.log.warn({ marketId: book.marketId, sport }, "market void before start");
    } catch (error) {
      summary.failed += 1;
      deps.log.warn({ marketId: book.marketId, error: message(error) }, "book update not stored");
    }
  }

  return summary;
}
