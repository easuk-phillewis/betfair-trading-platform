import { describe, expect, it, vi } from "vitest";
import {
  BETTING_URL,
  BetfairApiError,
  BetfairLoginError,
  BetfairResponseError,
  IDENTITY_URL,
  betfairCredentialsFromEnv,
  createBetfairClient,
} from "./client";

type Call = { url: string; headers: Record<string, string>; body: string };
type Reply = { status?: number; body: unknown } | Error;

/** A fake fetch that answers from a script, per URL, and records every request. */
function fakeBetfair(script: Record<string, Reply[]>) {
  const calls: Call[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({
      url,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: String(init?.body ?? ""),
    });
    const replies = script[url];
    const reply = replies?.shift();
    if (!reply) throw new Error(`unexpected request to ${url}`);
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  };
  return { fetch: fetchFn, calls, urls: () => calls.map((c) => c.url) };
}

const LOGIN = `${IDENTITY_URL}/login`;
const KEEP_ALIVE = `${IDENTITY_URL}/keepAlive`;
const op = (name: string) => `${BETTING_URL}/${name}/`;
const ok = (token = "tok-1") => ({ body: { token, product: "app", status: "SUCCESS", error: "" } });
const fail = (error: string) => ({ body: { token: "", product: "app", status: "FAIL", error } });
const apiError = (errorCode: string, status = 400) => ({
  status,
  body: { faultcode: "Client", faultstring: errorCode, detail: { APINGException: { errorCode } } },
});
const competitions = {
  body: [
    {
      competition: { id: "10932509", name: "English Premier League" },
      marketCount: 40,
      competitionRegion: "GBR",
    },
  ],
};

function makeClient(fake: ReturnType<typeof fakeBetfair>, overrides: { now?: () => number } = {}) {
  const log = { info: vi.fn(), warn: vi.fn() };
  const sleep = vi.fn(async () => undefined);
  const client = createBetfairClient({
    credentials: { appKey: "app-key-123", username: "user", password: "p&ss=word" },
    log,
    fetch: fake.fetch,
    sleep,
    retryDelayMs: () => 5,
    ...overrides,
  });
  return { client, log, sleep };
}

describe("betfair login", () => {
  it("posts the credentials as a form with the app key, and uses the token afterwards", async () => {
    const fake = fakeBetfair({
      [LOGIN]: [ok("tok-abc")],
      [op("listCompetitions")]: [competitions],
    });
    const { client } = makeClient(fake);

    const result = await client.listCompetitions({ eventTypeIds: ["1"] });

    expect(result[0]?.competition.name).toBe("English Premier League");
    const [login, list] = fake.calls;
    expect(login?.headers).toMatchObject({
      "X-Application": "app-key-123",
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    });
    expect(new URLSearchParams(login?.body)).toEqual(
      new URLSearchParams({ username: "user", password: "p&ss=word" }),
    );
    expect(list?.headers).toMatchObject({
      "X-Authentication": "tok-abc",
      "X-Application": "app-key-123",
    });
    expect(JSON.parse(list?.body ?? "")).toEqual({ filter: { eventTypeIds: ["1"] } });
  });

  it("never retries a refused login, and refuses later calls without contacting Betfair", async () => {
    const fake = fakeBetfair({ [LOGIN]: [fail("INVALID_USERNAME_OR_PASSWORD")] });
    const { client, log } = makeClient(fake);

    await expect(client.listCompetitions({})).rejects.toMatchObject({
      name: "BetfairLoginError",
      code: "INVALID_USERNAME_OR_PASSWORD",
      blocked: true,
    });
    await expect(client.login()).rejects.toBeInstanceOf(BetfairLoginError);
    await expect(client.listEvents({})).rejects.toBeInstanceOf(BetfairLoginError);
    expect(fake.urls()).toEqual([LOGIN]);
    // Neither the password nor the username is logged.
    expect(JSON.stringify(log.warn.mock.calls)).not.toMatch(/p&ss=word|"user"/);
  });

  it("waits out a temporary ban before allowing another login", async () => {
    let clock = 0;
    const fake = fakeBetfair({
      [LOGIN]: [fail("TEMPORARY_BAN_TOO_MANY_REQUESTS"), ok()],
      [op("listCompetitions")]: [competitions],
    });
    const { client } = makeClient(fake, { now: () => clock });

    await expect(client.login()).rejects.toMatchObject({ blocked: true });
    clock = 19 * 60_000;
    await expect(client.login()).rejects.toMatchObject({ blocked: true });
    expect(fake.urls()).toEqual([LOGIN]);

    clock = 20 * 60_000;
    await client.listCompetitions({});
    expect(fake.urls()).toEqual([LOGIN, LOGIN, op("listCompetitions")]);
  });

  it("does not block after a network failure, so a later call can log in", async () => {
    const fake = fakeBetfair({
      [LOGIN]: [new TypeError("fetch failed"), ok()],
      [op("listCompetitions")]: [competitions],
    });
    const { client } = makeClient(fake);
    await expect(client.login()).rejects.toMatchObject({ code: "NETWORK_ERROR", blocked: false });
    await expect(client.listCompetitions({})).resolves.toHaveLength(1);
  });

  it("shares one login between concurrent calls", async () => {
    const fake = fakeBetfair({
      [LOGIN]: [ok()],
      [op("listCompetitions")]: [competitions, competitions],
    });
    const { client } = makeClient(fake);
    await Promise.all([client.listCompetitions({}), client.listCompetitions({})]);
    expect(fake.urls().filter((u) => u === LOGIN)).toHaveLength(1);
  });
});

describe("betfair session", () => {
  it("logs in again once when the session has expired, then retries the call", async () => {
    const fake = fakeBetfair({
      [LOGIN]: [ok("old"), ok("new")],
      [op("listCompetitions")]: [apiError("INVALID_SESSION_INFORMATION"), competitions],
    });
    const { client } = makeClient(fake);
    await expect(client.listCompetitions({})).resolves.toHaveLength(1);
    expect(fake.calls.map((c) => c.headers["X-Authentication"] ?? "login")).toEqual([
      "login",
      "old",
      "login",
      "new",
    ]);
  });

  it("gives up if the session is rejected straight after logging in again", async () => {
    const fake = fakeBetfair({
      [LOGIN]: [ok(), ok()],
      [op("listCompetitions")]: [apiError("NO_SESSION"), apiError("NO_SESSION")],
    });
    const { client } = makeClient(fake);
    await expect(client.listCompetitions({})).rejects.toMatchObject({ code: "NO_SESSION" });
  });

  it("sends keepAlive once the session is old enough", async () => {
    let clock = 0;
    const fake = fakeBetfair({
      [LOGIN]: [ok("tok")],
      [KEEP_ALIVE]: [ok("tok")],
      [op("listCompetitions")]: [competitions, competitions, competitions],
    });
    const { client } = makeClient(fake, { now: () => clock });
    await client.listCompetitions({});
    clock = 60 * 60_000;
    await client.listCompetitions({});
    clock = 2 * 60 * 60_000;
    await client.listCompetitions({});
    expect(fake.urls()).toEqual([
      LOGIN,
      op("listCompetitions"),
      op("listCompetitions"),
      KEEP_ALIVE,
      op("listCompetitions"),
    ]);
    expect(fake.calls[3]?.headers).toMatchObject({ "X-Authentication": "tok" });
  });

  it("logs in again when keepAlive fails", async () => {
    let clock = 0;
    const fake = fakeBetfair({
      [LOGIN]: [ok("a"), ok("b")],
      [KEEP_ALIVE]: [fail("NO_SESSION")],
      [op("listCompetitions")]: [competitions, competitions],
    });
    const { client } = makeClient(fake, { now: () => clock });
    await client.listCompetitions({});
    clock = 3 * 60 * 60_000;
    await client.listCompetitions({});
    expect(fake.urls()).toEqual([
      LOGIN,
      op("listCompetitions"),
      KEEP_ALIVE,
      LOGIN,
      op("listCompetitions"),
    ]);
    expect(fake.calls[4]?.headers["X-Authentication"]).toBe("b");
  });
});

describe("betfair retries and errors", () => {
  it("retries TOO_MANY_REQUESTS, busy and 5xx responses with a delay", async () => {
    const fake = fakeBetfair({
      [LOGIN]: [ok()],
      [op("listEvents")]: [
        apiError("TOO_MANY_REQUESTS"),
        { status: 503, body: "busy" },
        { body: [] },
      ],
    });
    const { client, sleep } = makeClient(fake);
    await expect(client.listEvents({})).resolves.toEqual([]);
    expect(sleep).toHaveBeenCalledWith(5);
    expect(fake.urls().filter((u) => u === op("listEvents"))).toHaveLength(3);
  });

  it("stops after maxRetries and reports the last error", async () => {
    const fake = fakeBetfair({
      [LOGIN]: [ok()],
      [op("listEvents")]: [new TypeError("x"), new TypeError("x"), new TypeError("x")],
    });
    const { client } = makeClient(fake);
    await expect(client.listEvents({})).rejects.toMatchObject({
      name: "BetfairApiError",
      code: "NETWORK_ERROR",
      httpStatus: null,
    });
  });

  it("does not retry errors that will not go away", async () => {
    const fake = fakeBetfair({ [LOGIN]: [ok()], [op("listEvents")]: [apiError("TOO_MUCH_DATA")] });
    const { client } = makeClient(fake);
    const error = await client.listEvents({}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BetfairApiError);
    expect(error).toMatchObject({ code: "TOO_MUCH_DATA", httpStatus: 400 });
  });

  it("rejects a response that does not match the schema", async () => {
    const fake = fakeBetfair({
      [LOGIN]: [ok()],
      [op("listEvents")]: [{ body: [{ event: { id: 1 } }] }],
    });
    const { client } = makeClient(fake);
    await expect(client.listEvents({})).rejects.toBeInstanceOf(BetfairResponseError);
  });

  it("spaces requests out by the minimum interval", async () => {
    let clock = 1_000;
    const fake = fakeBetfair({
      [LOGIN]: [ok()],
      [op("listEvents")]: [{ body: [] }],
    });
    const sleeps: number[] = [];
    const client = createBetfairClient({
      credentials: { appKey: "k", username: "u", password: "p" },
      log: { info: () => {}, warn: () => {} },
      fetch: fake.fetch,
      now: () => clock,
      minRequestIntervalMs: 100,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
    });
    await client.listEvents({});
    expect(sleeps).toEqual([100]);
  });
});

describe("betfair market requests", () => {
  const book = (marketId: string) => ({
    marketId,
    isMarketDataDelayed: false,
    status: "OPEN",
    runners: [],
  });

  it("splits 60 markets into listMarketBook calls of 25, 25 and 10 with the price projection", async () => {
    const ids = Array.from({ length: 60 }, (_, i) => `1.${100 + i}`);
    const replies = [ids.slice(0, 25), ids.slice(25, 50), ids.slice(50)].map((chunk) => ({
      body: chunk.map(book),
    }));
    const fake = fakeBetfair({ [LOGIN]: [ok()], [op("listMarketBook")]: replies });
    const { client } = makeClient(fake);

    const books = await client.listMarketBook(ids);

    expect(books.map((b) => b.marketId)).toEqual(ids);
    const bodies = fake.calls.slice(1).map((c) => JSON.parse(c.body) as { marketIds: string[] });
    expect(bodies.map((b) => b.marketIds.length)).toEqual([25, 25, 10]);
    expect(bodies[0]).toMatchObject({
      priceProjection: {
        priceData: ["EX_BEST_OFFERS", "SP_AVAILABLE"],
        exBestOffersOverrides: { bestPricesDepth: 3 },
      },
    });
  });

  it("caps listMarketCatalogue at 100 markets and warns when the cap is reached", async () => {
    const markets = Array.from({ length: 100 }, (_, i) => ({
      marketId: `1.${i}`,
      marketName: "Match Odds",
    }));
    const fake = fakeBetfair({ [LOGIN]: [ok()], [op("listMarketCatalogue")]: [{ body: markets }] });
    const { client, log } = makeClient(fake);

    await client.listMarketCatalogue({ filter: { eventTypeIds: ["1"] }, maxResults: 500 });

    expect(JSON.parse(fake.calls[1]?.body ?? "")).toMatchObject({
      maxResults: 100,
      sort: "FIRST_TO_START",
    });
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ operation: "listMarketCatalogue" }),
      expect.stringContaining("limit"),
    );
  });
});

describe("betfairCredentialsFromEnv", () => {
  const env = { BETFAIR_APP_KEY: "k", BETFAIR_USERNAME: "u", BETFAIR_PASSWORD: "p" };

  it("maps the username and password login settings", () => {
    expect(betfairCredentialsFromEnv(env)).toEqual({ appKey: "k", username: "u", password: "p" });
  });

  it("refuses certificate settings, which are not implemented", () => {
    expect(() => betfairCredentialsFromEnv({ ...env, BETFAIR_CERT_PEM: "pem" })).toThrow(
      /certificate login is not implemented/,
    );
  });
});
