import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BETTING_URL, IDENTITY_URL, createBetfairClient } from "./client";
import { marketOutcome } from "./results";
import {
  competitionResultSchema,
  eventResultSchema,
  marketBookSchema,
  marketCatalogueSchema,
} from "./schemas";
import { FIXTURES_DIR, createRecorder, runBetfairSmoke } from "./smoke";

// Real Betfair responses recorded on 3 Dec 2026 with `npm run worker -- betfair:smoke --record`.
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(path.join(FIXTURES_DIR, `${name}.json`), "utf8"));

describe("recorded Betfair responses parse", () => {
  it("football competitions include the Premier League", () => {
    const list = z.array(competitionResultSchema).parse(fixture("football-competitions"));
    expect(list.map((c) => c.competition.name)).toContain("English Premier League");
  });

  it("Premier League events have dates", () => {
    const list = z.array(eventResultSchema).parse(fixture("premier-league-events"));
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((e) => e.event.openDate instanceof Date)).toBe(true);
  });

  it("Match Odds catalogue has three runners per market, including the draw", () => {
    const list = z.array(marketCatalogueSchema).parse(fixture("match-odds-catalogue"));
    for (const market of list) {
      expect(market.description?.marketType).toBe("MATCH_ODDS");
      expect(market.runners).toHaveLength(3);
      expect(market.runners.map((r) => r.runnerName)).toContain("The Draw");
    }
  });

  it("Match Odds books have live best prices on both sides", () => {
    const list = z.array(marketBookSchema).parse(fixture("match-odds-book"));
    for (const book of list) {
      expect(book.isMarketDataDelayed).toBe(false);
      for (const runner of book.runners) {
        const back = runner.ex?.availableToBack[0]?.price ?? 0;
        const lay = runner.ex?.availableToLay[0]?.price ?? 0;
        expect(back).toBeGreaterThan(1);
        expect(lay).toBeGreaterThanOrEqual(back);
        expect(runner.ex?.availableToBack.length).toBeLessThanOrEqual(3);
      }
    }
  });

  it("GB WIN catalogue carries runner metadata, and its books are open", () => {
    const catalogue = z.array(marketCatalogueSchema).parse(fixture("gb-win-catalogue"));
    expect(catalogue[0]?.runners[0]?.metadata).toHaveProperty("CLOTH_NUMBER_ALPHA");
    const books = z.array(marketBookSchema).parse(fixture("gb-win-book"));
    expect(books.map((b) => marketOutcome(b).state)).toEqual(["PENDING", "PENDING"]);
  });
});

describe("smoke command against recorded responses", () => {
  it("prints the fixtures in UK time and records only betting responses", async () => {
    const replies: Record<string, unknown> = {
      [`${IDENTITY_URL}/login`]: { token: "secret-token", status: "SUCCESS", error: "" },
      [`${BETTING_URL}/listCompetitions/`]: fixture("football-competitions"),
      [`${BETTING_URL}/listEvents/`]: fixture("premier-league-events"),
      [`${BETTING_URL}/listMarketCatalogue/`]: fixture("match-odds-catalogue"),
      [`${BETTING_URL}/listMarketBook/`]: fixture("match-odds-book"),
    };
    const base: typeof fetch = async (input) =>
      new Response(JSON.stringify(replies[String(input)]), { status: 200 });
    const recorder = createRecorder(base);
    const client = createBetfairClient({
      credentials: { appKey: "k", username: "u", password: "p" },
      log: { info: () => {}, warn: () => {} },
      fetch: recorder.fetch,
      sleep: async () => undefined,
    });
    const lines: string[] = [];
    const saved = new Map<string, unknown>();

    const result = await runBetfairSmoke({
      client,
      out: (line) => lines.push(line),
      now: () => new Date("2026-12-03T10:58:00Z"),
      record: async (name, body) => void saved.set(name, body),
      take: recorder.take,
    });

    expect(result).toEqual({ fixtures: 10 });
    expect(lines).toContain("isMarketDataDelayed: false (live prices).");
    expect(lines).toContain("Competition: English Premier League (id 10932509)");
    expect(lines).toContain("  03 Dec 2026 20:00 GMT  Tottenham v Fulham  matched £233,944");
    expect([...saved.keys()]).toEqual([
      "football-competitions",
      "premier-league-events",
      "match-odds-catalogue",
      "match-odds-book",
      "gb-win-catalogue", // the fake serves the football replies again here
      "gb-win-book",
    ]);
    expect(JSON.stringify([...saved.values()])).not.toContain("secret-token");
  });
});
