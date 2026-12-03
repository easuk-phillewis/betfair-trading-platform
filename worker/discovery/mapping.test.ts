import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  competitionResultSchema,
  marketBookSchema,
  marketCatalogueSchema,
} from "../betfair/schemas";
import { FIXTURES_DIR } from "../betfair/smoke";
import {
  matchBetfairCompetition,
  raceName,
  toBookUpdate,
  toDiscoveredMarket,
  toSelection,
} from "./mapping";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(path.join(FIXTURES_DIR, `${name}.json`), "utf8"));
const football = z.array(marketCatalogueSchema).parse(fixture("match-odds-catalogue"));
const racing = z.array(marketCatalogueSchema).parse(fixture("gb-win-catalogue"));

describe("matchBetfairCompetition", () => {
  const competitions = z.array(competitionResultSchema).parse(fixture("football-competitions"));

  it("finds Betfair's 'English Premier League' for our 'Premier League'", () => {
    expect(matchBetfairCompetition("Premier League", competitions)?.competition.id).toBe(
      "10932509",
    );
  });

  it("prefers an exact name and returns nothing for an unknown one", () => {
    expect(matchBetfairCompetition("English Premier League", competitions)?.competition.id).toBe(
      "10932509",
    );
    expect(matchBetfairCompetition("Martian League", competitions)).toBeUndefined();
  });
});

describe("toDiscoveredMarket", () => {
  it("maps a Match Odds market to a match with home, away and draw", () => {
    const market = football.find((m) => m.event?.name === "Tottenham v Fulham");
    if (!market) throw new Error("fixture missing");
    const result = toDiscoveredMarket(market, "FOOTBALL", "comp-1");
    expect(result).toMatchObject({
      market: {
        sport: "FOOTBALL",
        competitionId: "comp-1",
        betfairEventId: "36348361",
        eventName: "Tottenham v Fulham",
        scheduledStart: new Date("2026-12-03T20:00:00Z"),
        marketType: "MATCH_ODDS",
        bspMarket: true,
      },
    });
    if (!("market" in result)) throw new Error("skipped");
    expect(result.market.selections.map((s) => [s.displayName, s.role])).toEqual([
      ["Tottenham", "HOME"],
      ["Fulham", "AWAY"],
      ["The Draw", "DRAW"],
    ]);
  });

  it("maps a WIN market to one race named by UK time and course, with no Betfair event id", () => {
    const [market] = racing;
    if (!market) throw new Error("fixture missing");
    const result = toDiscoveredMarket(market, "HORSE_RACING", null);
    if (!("market" in result)) throw new Error("skipped");
    expect(result.market).toMatchObject({
      venue: "Market Rasen",
      betfairEventId: null,
      eventName: "11:48 Market Rasen",
      marketType: "WIN",
    });
    expect(result.market.selections[0]).toEqual({
      betfairSelectionId: 91656939,
      displayName: "Final Surprise",
      role: "RUNNER",
      sortPriority: 1,
      clothNumber: 4,
      stallDraw: null,
      jockeyName: "Tom Broughton",
      trainerName: "Alastair Ralph",
    });
  });

  it("skips a football market without a competition, and a race without a venue", () => {
    const [match] = football;
    const [race] = racing;
    if (!match || !race) throw new Error("fixture missing");
    expect(toDiscoveredMarket(match, "FOOTBALL", null)).toEqual({ skipped: "no competition" });
    const noVenue = { ...race, event: { ...race.event, id: "1", name: "x", venue: undefined } };
    expect(toDiscoveredMarket(noVenue, "HORSE_RACING", null)).toEqual({ skipped: "no venue" });
  });
});

describe("toSelection", () => {
  it("keeps only whole cloth numbers and draws", () => {
    const runner = {
      selectionId: 1,
      runnerName: " Horse ",
      handicap: 0,
      sortPriority: 3,
      metadata: { CLOTH_NUMBER: "1A", STALL_DRAW: "7", JOCKEY_NAME: " ", TRAINER_NAME: null },
    };
    expect(toSelection(runner, "HORSE_RACING")).toMatchObject({
      displayName: "Horse",
      clothNumber: null,
      stallDraw: 7,
      jockeyName: null,
      trainerName: null,
    });
  });
});

describe("raceName", () => {
  it("uses UK time, including British Summer Time", () => {
    expect(raceName(new Date("2026-07-01T13:30:00Z"), "Ascot")).toBe("14:30 Ascot");
    expect(raceName(new Date("2026-12-03T13:30:00Z"), "Ascot")).toBe("13:30 Ascot");
  });
});

describe("toBookUpdate", () => {
  const book = (status: string, runners: { status: string; removalDate?: string }[]) =>
    marketBookSchema.parse({
      marketId: "1.5",
      isMarketDataDelayed: false,
      status,
      runners: runners.map((r, i) => ({ selectionId: i + 1, handicap: 0, ...r })),
    });

  it("reports non-runners with their removal time", () => {
    const update = toBookUpdate(
      book("OPEN", [
        { status: "ACTIVE" },
        { status: "REMOVED", removalDate: "2026-12-03T09:00:00.000Z" },
        { status: "REMOVED_VACANT" },
      ]),
    );
    expect(update).toEqual({
      betfairMarketId: "1.5",
      marketStatus: "OPEN",
      voidBeforeStart: false,
      removed: [
        { betfairSelectionId: 2, removedAt: new Date("2026-12-03T09:00:00Z") },
        { betfairSelectionId: 3, removedAt: null },
      ],
    });
  });

  it("treats INACTIVE as suspended, and a closed market with no winner as void", () => {
    expect(toBookUpdate(book("INACTIVE", [])).marketStatus).toBe("SUSPENDED");
    expect(toBookUpdate(book("CLOSED", [{ status: "REMOVED" }])).voidBeforeStart).toBe(true);
    expect(toBookUpdate(book("CLOSED", [{ status: "WINNER" }])).voidBeforeStart).toBe(false);
  });
});
