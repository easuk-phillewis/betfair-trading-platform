import { z } from "zod";
import {
  apiErrorSchema,
  competitionResultSchema,
  eventResultSchema,
  marketBookSchema,
  marketCatalogueSchema,
  sessionResponseSchema,
  type CompetitionResult,
  type EventResult,
  type MarketBook,
  type MarketCatalogue,
} from "./schemas";
import {
  BEST_PRICES_DEPTH,
  MARKET_BOOK_PRICE_DATA,
  MARKET_BOOK_WEIGHT,
  MARKET_CATALOGUE_PROJECTION,
  MARKET_CATALOGUE_WEIGHT,
  chunkByWeight,
  maxMarketsPerRequest,
} from "./weights";

// Betfair Exchange client: interactive (username and password) login, keep-alive and the
// REST Betting API, using the built-in fetch. Read-only: v1 places no bets (CLAUDE.md rule 6),
// so no betting operation (placeOrders and so on) exists here.
//
// Safety rules:
// - A rejected login is never retried automatically. Repeated wrong-password attempts can lock
//   the Betfair account, so after a FAIL every later call throws until the worker restarts
//   (or, for Betfair's temporary ban, until the ban period has passed).
// - Requests go out one at a time with a short gap between them.
// - The password and session token are never logged.

export const IDENTITY_URL = "https://identitysso.betfair.com/api";
export const BETTING_URL = "https://api.betfair.com/exchange/betting/rest/v1.0";

/** Betfair asks clients to wait 20 minutes after TEMPORARY_BAN_TOO_MANY_REQUESTS. */
const TEMPORARY_BAN_MS = 20 * 60_000;
const SESSION_ERRORS = new Set(["INVALID_SESSION_INFORMATION", "NO_SESSION"]);
const RETRYABLE_ERRORS = new Set([
  "TOO_MANY_REQUESTS",
  "SERVICE_BUSY",
  "TIMEOUT_ERROR",
  "UNEXPECTED_ERROR",
  "NETWORK_ERROR",
]);

export type BetfairCredentials = { appKey: string; username: string; password: string };

export type BetfairLog = {
  info: (obj: object, msg: string) => void;
  warn: (obj: object, msg: string) => void;
};

export type MarketFilter = {
  textQuery?: string;
  eventTypeIds?: string[];
  eventIds?: string[];
  competitionIds?: string[];
  marketIds?: string[];
  marketCountries?: string[];
  marketTypeCodes?: string[];
  inPlayOnly?: boolean;
  /** ISO 8601 UTC strings. */
  marketStartTime?: { from?: string; to?: string };
};

export type MarketSort = "FIRST_TO_START" | "LAST_TO_START" | "MAXIMUM_TRADED" | "MINIMUM_TRADED";

export type BetfairClientOptions = {
  credentials: BetfairCredentials;
  log: BetfairLog;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Send keepAlive when the session is older than this. Betfair sessions last 12 hours or more. */
  keepAliveAfterMs?: number;
  /** Minimum gap between the starts of two requests. */
  minRequestIntervalMs?: number;
  timeoutMs?: number;
  /** Extra attempts for retryable errors (busy, rate limited, timeouts, 5xx, network). */
  maxRetries?: number;
  retryDelayMs?: (attempt: number) => number;
};

export class BetfairLoginError extends Error {
  override name = "BetfairLoginError";
  constructor(
    /** Betfair's error code (INVALID_USERNAME_OR_PASSWORD and so on), or HTTP_n / NETWORK_ERROR. */
    readonly code: string,
    /** True when no further login will be attempted until restart or the ban ends. */
    readonly blocked: boolean,
  ) {
    super(
      blocked
        ? `Betfair login refused (${code}). No further login attempts will be made until ${
            code === "TEMPORARY_BAN_TOO_MANY_REQUESTS" ? "the ban ends" : "the worker restarts"
          }. Check the Betfair credentials.`
        : `Betfair login failed (${code})`,
    );
  }
}

export class BetfairApiError extends Error {
  override name = "BetfairApiError";
  constructor(
    readonly operation: string,
    readonly code: string,
    readonly httpStatus: number | null,
  ) {
    super(`Betfair ${operation} failed: ${code}${httpStatus ? ` (HTTP ${httpStatus})` : ""}`);
  }
}

export class BetfairResponseError extends Error {
  override name = "BetfairResponseError";
  constructor(
    readonly operation: string,
    readonly issues: string[],
  ) {
    super(`Betfair ${operation} returned an unexpected response: ${issues.slice(0, 3).join("; ")}`);
  }
}

export type BetfairClient = ReturnType<typeof createBetfairClient>;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const defaultRetryDelay = (attempt: number) => 1_000 * 2 ** (attempt - 1);

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const schemaArray = <S extends z.ZodType>(schema: S) => z.array(schema);

function describeIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
}

export function createBetfairClient(options: BetfairClientOptions) {
  const { credentials, log } = options;
  const doFetch = options.fetch ?? fetch;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const keepAliveAfterMs = options.keepAliveAfterMs ?? 2 * 60 * 60_000;
  const minRequestIntervalMs = options.minRequestIntervalMs ?? 100;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxRetries = options.maxRetries ?? 2;
  const retryDelayMs = options.retryDelayMs ?? defaultRetryDelay;

  let token: string | null = null;
  let sessionAt = 0;
  let loginInFlight: Promise<string> | null = null;
  let blockedError: BetfairLoginError | null = null;
  let blockedUntil = 0; // 0 with blockedError set = until restart

  // ---------- one request at a time ----------
  let queue: Promise<unknown> = Promise.resolve();
  let lastRequestAt = Number.NEGATIVE_INFINITY;

  function paced<T>(send: () => Promise<T>): Promise<T> {
    const run = queue.then(async () => {
      const wait = lastRequestAt + minRequestIntervalMs - now();
      if (wait > 0) await sleep(wait);
      lastRequestAt = now();
      return send();
    });
    queue = run.catch(() => undefined);
    return run;
  }

  type RawResponse = { status: number; ok: boolean; body: unknown };

  function post(url: string, headers: Record<string, string>, body: string): Promise<RawResponse> {
    return paced(async () => {
      const response = await doFetch(url, {
        method: "POST",
        headers: { "X-Application": credentials.appKey, Accept: "application/json", ...headers },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await response.text();
      return { status: response.status, ok: response.ok, body: parseJson(text) };
    });
  }

  // ---------- identity ----------
  function checkNotBlocked(): void {
    if (!blockedError) return;
    if (blockedUntil > 0 && now() >= blockedUntil) {
      blockedError = null;
      blockedUntil = 0;
      return;
    }
    throw blockedError;
  }

  async function doLogin(): Promise<string> {
    checkNotBlocked();
    let response: RawResponse;
    try {
      response = await post(
        `${IDENTITY_URL}/login`,
        { "Content-Type": "application/x-www-form-urlencoded" },
        new URLSearchParams({
          username: credentials.username,
          password: credentials.password,
        }).toString(),
      );
    } catch {
      // No answer from Betfair: not a refused login, so a later call may try again.
      throw new BetfairLoginError("NETWORK_ERROR", false);
    }
    const parsed = sessionResponseSchema.safeParse(response.body);
    if (!response.ok || !parsed.success) {
      throw new BetfairLoginError(`HTTP_${response.status}`, false);
    }
    const { status, error } = parsed.data;
    if (status === "SUCCESS" && parsed.data.token) {
      token = parsed.data.token;
      sessionAt = now();
      log.info({ operation: "login" }, "betfair login succeeded");
      return token;
    }
    const code = error || status;
    blockedError = new BetfairLoginError(code, true);
    blockedUntil = code === "TEMPORARY_BAN_TOO_MANY_REQUESTS" ? now() + TEMPORARY_BAN_MS : 0;
    log.warn({ operation: "login", code, status }, "betfair login refused; not retrying");
    throw blockedError;
  }

  /** Logs in. Concurrent callers share one attempt. */
  function login(): Promise<string> {
    loginInFlight ??= doLogin().finally(() => {
      loginInFlight = null;
    });
    return loginInFlight;
  }

  /** Extends the session. On failure the session is dropped and the next call logs in again. */
  async function keepAlive(): Promise<boolean> {
    if (!token) return false;
    try {
      const response = await post(`${IDENTITY_URL}/keepAlive`, { "X-Authentication": token }, "");
      const parsed = sessionResponseSchema.safeParse(response.body);
      if (response.ok && parsed.success && parsed.data.status === "SUCCESS") {
        sessionAt = now();
        return true;
      }
      log.warn(
        { operation: "keepAlive", code: parsed.success ? parsed.data.error : response.status },
        "betfair keepAlive failed; will log in again",
      );
    } catch {
      log.warn({ operation: "keepAlive" }, "betfair keepAlive network error; will log in again");
    }
    token = null;
    return false;
  }

  async function logout(): Promise<void> {
    if (!token) return;
    const current = token;
    token = null;
    try {
      await post(`${IDENTITY_URL}/logout`, { "X-Authentication": current }, "");
    } catch {
      // The session expires on its own; nothing else to do.
    }
  }

  async function session(): Promise<string> {
    if (token && now() - sessionAt >= keepAliveAfterMs) await keepAlive();
    return token ?? login();
  }

  // ---------- betting API ----------
  async function call<S extends z.ZodType>(
    operation: string,
    params: object,
    schema: S,
  ): Promise<z.output<S>> {
    let reloggedIn = false;
    for (let attempt = 0; ; attempt += 1) {
      const current = await session();
      let response: RawResponse | null = null;
      try {
        response = await post(
          `${BETTING_URL}/${operation}/`,
          { "Content-Type": "application/json", "X-Authentication": current },
          JSON.stringify(params),
        );
      } catch {
        response = null;
      }

      if (response?.ok) {
        const parsed = schema.safeParse(response.body);
        if (!parsed.success)
          throw new BetfairResponseError(operation, describeIssues(parsed.error));
        return parsed.data;
      }

      const code = response ? errorCode(response) : "NETWORK_ERROR";
      const httpStatus = response?.status ?? null;

      if (SESSION_ERRORS.has(code) && !reloggedIn) {
        reloggedIn = true;
        if (token === current) token = null;
        log.info({ operation, code }, "betfair session expired; logging in again");
        continue;
      }
      const retryable = RETRYABLE_ERRORS.has(code) || (httpStatus !== null && httpStatus >= 500);
      if (retryable && attempt < maxRetries) {
        const delay = retryDelayMs(attempt + 1);
        log.warn({ operation, code, httpStatus, attempt: attempt + 1, delay }, "betfair retry");
        await sleep(delay);
        continue;
      }
      throw new BetfairApiError(operation, code, httpStatus);
    }
  }

  function errorCode(response: RawResponse): string {
    const parsed = apiErrorSchema.safeParse(response.body);
    return (
      (parsed.success ? parsed.data.detail?.APINGException?.errorCode : undefined) ??
      `HTTP_${response.status}`
    );
  }

  async function listCompetitions(filter: MarketFilter): Promise<CompetitionResult[]> {
    return call("listCompetitions", { filter }, schemaArray(competitionResultSchema));
  }

  async function listEvents(filter: MarketFilter): Promise<EventResult[]> {
    return call("listEvents", { filter }, schemaArray(eventResultSchema));
  }

  async function listMarketCatalogue(args: {
    filter: MarketFilter;
    maxResults?: number;
    sort?: MarketSort;
  }): Promise<MarketCatalogue[]> {
    const limit = maxMarketsPerRequest(MARKET_CATALOGUE_WEIGHT);
    const maxResults = Math.min(args.maxResults ?? limit, limit);
    const result = await call(
      "listMarketCatalogue",
      {
        filter: args.filter,
        marketProjection: MARKET_CATALOGUE_PROJECTION,
        sort: args.sort ?? "FIRST_TO_START",
        maxResults,
      },
      schemaArray(marketCatalogueSchema),
    );
    if (result.length >= maxResults && maxResults === limit) {
      log.warn(
        { operation: "listMarketCatalogue", maxResults },
        "catalogue hit the per-request limit; narrow the filter to see every market",
      );
    }
    return result;
  }

  /** Prices for any number of markets, split into requests under the weight limit. */
  async function listMarketBook(marketIds: readonly string[]): Promise<MarketBook[]> {
    const books: MarketBook[] = [];
    for (const chunk of chunkByWeight(marketIds, MARKET_BOOK_WEIGHT)) {
      const result = await call(
        "listMarketBook",
        {
          marketIds: chunk,
          priceProjection: {
            priceData: MARKET_BOOK_PRICE_DATA,
            exBestOffersOverrides: { bestPricesDepth: BEST_PRICES_DEPTH },
          },
        },
        schemaArray(marketBookSchema),
      );
      books.push(...result);
    }
    return books;
  }

  return {
    login,
    keepAlive,
    logout,
    listCompetitions,
    listEvents,
    listMarketCatalogue,
    listMarketBook,
    get hasSession() {
      return token !== null;
    },
  };
}

/** Builds the client from the worker environment. Certificate login is not implemented. */
export function betfairCredentialsFromEnv(env: {
  BETFAIR_APP_KEY: string;
  BETFAIR_USERNAME: string;
  BETFAIR_PASSWORD: string;
  BETFAIR_CERT_PEM?: string | undefined;
}): BetfairCredentials {
  if (env.BETFAIR_CERT_PEM) {
    throw new Error(
      "BETFAIR_CERT_PEM is set, but certificate login is not implemented. Remove BETFAIR_CERT_PEM and BETFAIR_KEY_PEM to use username and password login.",
    );
  }
  return {
    appKey: env.BETFAIR_APP_KEY,
    username: env.BETFAIR_USERNAME,
    password: env.BETFAIR_PASSWORD,
  };
}
