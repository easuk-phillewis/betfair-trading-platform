import { formatUkTime } from "../../src/lib/time";
import type {
  CompetitionResult,
  MarketBook,
  MarketCatalogue,
  RunnerCatalog,
} from "../betfair/schemas";

// Turns Betfair catalogue entries into the rows discovery stores (Implementation Plan Step 1.3).
// Pure functions, no database. One event per football match; for racing one event per race,
// because a Betfair racing "event" is a whole meeting (Backend_Schema.md: an event is a match
// or a race).

export type Sport = "FOOTBALL" | "HORSE_RACING";
export type SelectionRole = "HOME" | "AWAY" | "DRAW" | "RUNNER";
export type MarketStatus = "OPEN" | "SUSPENDED" | "CLOSED";

export type DiscoveredSelection = {
  betfairSelectionId: number;
  displayName: string;
  role: SelectionRole;
  sortPriority: number;
  clothNumber: number | null;
  stallDraw: number | null;
  jockeyName: string | null;
  trainerName: string | null;
};

export type DiscoveredMarket = {
  sport: Sport;
  /** Football: the competition row id. Racing: resolved from `venue`. */
  competitionId: string | null;
  venue: string | null;
  /** Set for football only. Racing meetings share one Betfair event, so races store null. */
  betfairEventId: string | null;
  eventName: string;
  scheduledStart: Date;
  marketType: "MATCH_ODDS" | "WIN";
  betfairMarketId: string;
  bspMarket: boolean;
  selections: DiscoveredSelection[];
};

/**
 * Finds the Betfair competition for one of our competition names. Betfair prefixes some names
 * with the country ("English Premier League" for our "Premier League").
 */
export function matchBetfairCompetition(
  name: string,
  candidates: readonly CompetitionResult[],
): CompetitionResult | undefined {
  const target = name.trim().toLowerCase();
  const exact = candidates.find((c) => c.competition.name.toLowerCase() === target);
  if (exact) return exact;
  return candidates.find(
    (c) =>
      c.competition.name.toLowerCase() === `english ${target}` &&
      (c.competitionRegion === undefined || c.competitionRegion === "GBR"),
  );
}

/** Betfair lists Match Odds runners home, away, then "The Draw". */
export function footballRole(runner: RunnerCatalog): SelectionRole {
  if (runner.runnerName.trim().toLowerCase() === "the draw") return "DRAW";
  if (runner.sortPriority === 1) return "HOME";
  if (runner.sortPriority === 2) return "AWAY";
  return "DRAW";
}

/** smallint columns: a whole number in range, otherwise null ("1A" cloth numbers are kept null). */
function smallInt(value: string | null | undefined): number | null {
  if (value === null || value === undefined || !/^\d{1,4}$/.test(value.trim())) return null;
  return Number(value.trim());
}

const text = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

export function toSelection(runner: RunnerCatalog, sport: Sport): DiscoveredSelection {
  const meta = runner.metadata ?? {};
  return {
    betfairSelectionId: runner.selectionId,
    displayName: runner.runnerName.trim(),
    role: sport === "FOOTBALL" ? footballRole(runner) : "RUNNER",
    sortPriority: runner.sortPriority,
    clothNumber: smallInt(meta.CLOTH_NUMBER),
    stallDraw: smallInt(meta.STALL_DRAW),
    jockeyName: text(meta.JOCKEY_NAME),
    trainerName: text(meta.TRAINER_NAME),
  };
}

/** "14:30 Ascot", in UK time like the racecard. */
export const raceName = (start: Date, venue: string) => `${formatUkTime(start)} ${venue}`;

/** Returns null (with the reason) for a catalogue entry that cannot be stored. */
export function toDiscoveredMarket(
  market: MarketCatalogue,
  sport: Sport,
  competitionId: string | null,
): { market: DiscoveredMarket } | { skipped: string } {
  const start = market.marketStartTime ?? market.event?.openDate;
  if (!start) return { skipped: "no start time" };
  if (!market.event) return { skipped: "no event" };
  if (market.runners.length === 0) return { skipped: "no runners" };

  const selections = market.runners.map((r) => toSelection(r, sport));
  if (sport === "FOOTBALL") {
    if (!competitionId) return { skipped: "no competition" };
    return {
      market: {
        sport,
        competitionId,
        venue: null,
        betfairEventId: market.event.id,
        eventName: market.event.name.trim(),
        scheduledStart: start,
        marketType: "MATCH_ODDS",
        betfairMarketId: market.marketId,
        bspMarket: market.description?.bspMarket ?? false,
        selections,
      },
    };
  }

  const venue = text(market.event.venue);
  if (!venue) return { skipped: "no venue" };
  return {
    market: {
      sport,
      competitionId: null,
      venue,
      betfairEventId: null,
      eventName: raceName(start, venue),
      scheduledStart: start,
      marketType: "WIN",
      betfairMarketId: market.marketId,
      bspMarket: market.description?.bspMarket ?? false,
      selections,
    },
  };
}

export type BookUpdate = {
  betfairMarketId: string;
  marketStatus: MarketStatus;
  /** Closed before the start with no winner: abandoned race or postponed match. */
  voidBeforeStart: boolean;
  removed: { betfairSelectionId: number; removedAt: Date | null }[];
};

/** What an upcoming market's book says about status changes and non-runners. */
export function toBookUpdate(book: MarketBook): BookUpdate {
  const marketStatus: MarketStatus = book.status === "INACTIVE" ? "SUSPENDED" : book.status;
  const hasWinner = book.runners.some((r) => r.status === "WINNER");
  return {
    betfairMarketId: book.marketId,
    marketStatus,
    voidBeforeStart: book.status === "CLOSED" && !hasWinner,
    removed: book.runners
      .filter((r) => r.status === "REMOVED" || r.status === "REMOVED_VACANT")
      .map((r) => ({ betfairSelectionId: r.selectionId, removedAt: r.removalDate ?? null })),
  };
}
