import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { formatUkDateTimeWithZone } from "../../src/lib/time";
import { BETTING_URL, type BetfairClient } from "./client";
import { EVENT_TYPE_FOOTBALL, EVENT_TYPE_HORSE_RACING, type MarketBook } from "./schemas";

// `npm run worker -- betfair:smoke [--record]`: logs in, finds the next Premier League fixtures
// and prints their Match Odds. With --record it also saves the raw responses as test fixtures.
// Only betting API responses are recorded; login and keep-alive responses (the session token)
// never pass through the recorder.

export const FIXTURES_DIR = path.join("worker", "betfair", "fixtures");
const DAY_MS = 24 * 60 * 60_000;

/** Wraps fetch and keeps the latest raw body of each betting API operation. */
export function createRecorder(base: typeof fetch) {
  const latest = new Map<string, unknown>();
  const recordingFetch: typeof fetch = async (input, init) => {
    const response = await base(input, init);
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(`${BETTING_URL}/`) && response.ok) {
      const operation = url.slice(BETTING_URL.length + 1).replace(/\/$/, "");
      latest.set(operation, JSON.parse(await response.clone().text()) as unknown);
    }
    return response;
  };
  return {
    fetch: recordingFetch,
    take(operation: string): unknown {
      const body = latest.get(operation);
      latest.delete(operation);
      return body;
    },
  };
}

export type SmokeDeps = {
  client: BetfairClient;
  out: (line: string) => void;
  now: () => Date;
  /** Present with --record: called with a fixture name and the raw response to save. */
  record?: (name: string, body: unknown) => Promise<void>;
  take?: (operation: string) => unknown;
};

const price = (value: number | undefined) => (value === undefined ? "  -  " : value.toFixed(2));

function printBook(out: (line: string) => void, names: Map<number, string>, book?: MarketBook) {
  if (!book) {
    out("    (no prices returned)");
    return;
  }
  for (const runner of book.runners) {
    const back = runner.ex?.availableToBack[0]?.price;
    const lay = runner.ex?.availableToLay[0]?.price;
    const name = names.get(runner.selectionId) ?? String(runner.selectionId);
    out(`    ${name.padEnd(28)} back ${price(back).padStart(6)}   lay ${price(lay).padStart(6)}`);
  }
}

export async function runBetfairSmoke(deps: SmokeDeps): Promise<{ fixtures: number }> {
  const { client, out } = deps;
  const save = async (name: string, operation: string) => {
    if (deps.record && deps.take) await deps.record(name, deps.take(operation));
  };

  await client.login();
  out("Logged in to Betfair.");

  const competitions = await client.listCompetitions({
    eventTypeIds: [EVENT_TYPE_FOOTBALL],
    marketCountries: ["GB"],
  });
  await save("football-competitions", "listCompetitions");
  const premierLeague =
    competitions.find((c) => c.competition.name === "English Premier League") ??
    competitions.find(
      (c) => /premier league/i.test(c.competition.name) && /^GB/.test(c.competitionRegion ?? ""),
    );
  if (!premierLeague) throw new Error("Premier League not found in listCompetitions");
  out(`Competition: ${premierLeague.competition.name} (id ${premierLeague.competition.id})`);

  const from = deps.now();
  const to = new Date(from.getTime() + 14 * DAY_MS);
  const events = await client.listEvents({
    competitionIds: [premierLeague.competition.id],
    marketStartTime: { from: from.toISOString(), to: to.toISOString() },
  });
  await save("premier-league-events", "listEvents");
  if (events.length === 0) {
    out("No Premier League fixtures in the next 14 days.");
    return { fixtures: 0 };
  }

  const next = [...events]
    .sort((a, b) => a.event.openDate.getTime() - b.event.openDate.getTime())
    .slice(0, 10);
  const catalogue = await client.listMarketCatalogue({
    filter: { eventIds: next.map((e) => e.event.id), marketTypeCodes: ["MATCH_ODDS"] },
  });
  await save("match-odds-catalogue", "listMarketCatalogue");
  const books = await client.listMarketBook(catalogue.map((m) => m.marketId));
  await save("match-odds-book", "listMarketBook");
  const bookById = new Map(books.map((b) => [b.marketId, b]));

  out("");
  out(`Next ${next.length} Premier League fixtures (UK time), Match Odds best back / lay:`);
  for (const { event } of next) {
    const market = catalogue.find((m) => m.event?.id === event.id);
    const book = market ? bookById.get(market.marketId) : undefined;
    const matched =
      book?.totalMatched === undefined
        ? ""
        : `  matched £${Math.round(book.totalMatched).toLocaleString("en-GB")}`;
    out(`  ${formatUkDateTimeWithZone(event.openDate)}  ${event.name}${matched}`);
    if (market) {
      printBook(out, new Map(market.runners.map((r) => [r.selectionId, r.runnerName])), book);
    } else {
      out("    (no Match Odds market yet)");
    }
  }

  const delayed = books.some((b) => b.isMarketDataDelayed);
  out("");
  out(
    delayed
      ? "WARNING: isMarketDataDelayed is true. This app key gives delayed prices; the platform needs a live key."
      : "isMarketDataDelayed: false (live prices).",
  );

  if (deps.record) {
    // A small GB racing sample for the WIN-market fixtures (runner metadata, SP fields).
    const racing = await client.listMarketCatalogue({
      filter: {
        eventTypeIds: [EVENT_TYPE_HORSE_RACING],
        marketCountries: ["GB"],
        marketTypeCodes: ["WIN"],
        marketStartTime: { from: from.toISOString() },
      },
      maxResults: 2,
    });
    await save("gb-win-catalogue", "listMarketCatalogue");
    if (racing.length > 0) {
      await client.listMarketBook(racing.map((m) => m.marketId));
      await save("gb-win-book", "listMarketBook");
    }
    out(`Recorded fixtures in ${FIXTURES_DIR}.`);
  }
  return { fixtures: next.length };
}

export async function writeFixture(name: string, body: unknown): Promise<void> {
  if (body === undefined) return;
  await mkdir(FIXTURES_DIR, { recursive: true });
  await writeFile(path.join(FIXTURES_DIR, `${name}.json`), `${JSON.stringify(body, null, 2)}\n`);
}
