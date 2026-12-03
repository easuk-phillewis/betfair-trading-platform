import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { exitOnInvalidEnv, loadWorkerEnv, unconfiguredFeatures } from "../src/lib/env";
import { createLogger } from "../src/lib/logger";
import { betfairCredentialsFromEnv, createBetfairClient } from "./betfair/client";
import { createRecorder, runBetfairSmoke, writeFixture } from "./betfair/smoke";
import { createDailyTask } from "./daily-task";
import { getWorkerDb } from "./db";
import { createPgJobQueue } from "./jobs/queue";
import type { JobHandlers } from "./jobs/runner";
import { createMonthlyPartitions } from "./maintenance";
import { loadSettings } from "./settings";
import { createTick } from "./tick";
import { createTickLoop } from "./tick-loop";

// Worker entry point: `npm run worker`. The script loads .env; the role connection string
// (DATABASE_URL_WORKER) lives in .env.local locally, so load that too. In Azure both are absent
// and everything comes from the container's environment. Existing variables are never overwritten.
if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const TICK_INTERVAL_MS = 60_000;

const log = createLogger("worker");
const workerId = `${hostname()}:${process.pid}`;

// No job types are handled yet. Handlers are added by later steps (backtests, rematching, AI).
const handlers: JobHandlers = {};

function main(): void {
  exitOnInvalidEnv(() => loadWorkerEnv());
  const notConfigured = unconfiguredFeatures();
  if (notConfigured.length > 0) {
    log.warn({ notConfigured }, "optional features not configured; they will fail when used");
  }

  const db = getWorkerDb();
  const queue = createPgJobQueue(db, workerId);
  const partitions = createDailyTask(async () => {
    const created = await createMonthlyPartitions(db);
    log.info({ created }, "create_monthly_partitions(3)");
  });

  let stopping = false;
  const loop = createTickLoop({
    intervalMs: TICK_INTERVAL_MS,
    tick: createTick({
      loadSettings: () => loadSettings(db),
      queue,
      handlers,
      partitions,
      log,
      shouldStop: () => stopping,
    }),
    onError: (error, tick) =>
      log.error(
        { tick, error: error instanceof Error ? error.message : String(error) },
        "tick failed",
      ),
  });

  const shutdown = (signal: NodeJS.Signals) => {
    if (stopping) {
      log.warn({ signal }, "second signal, exiting without waiting");
      process.exit(1);
    }
    stopping = true;
    log.info({ signal }, "shutting down after the current tick");
    void loop
      .stop()
      .then(() => db.$disconnect())
      .then(() => {
        log.info({ ticks: loop.ticks }, "worker stopped");
        process.exitCode = 0;
      })
      .catch((error: unknown) => {
        log.error(
          { error: error instanceof Error ? error.message : String(error) },
          "shutdown failed",
        );
        process.exit(1);
      });
  };
  // shutdown() handles a repeat: a second Ctrl+C (or SIGTERM) forces exit.
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  log.info(
    { workerId, tickIntervalMs: TICK_INTERVAL_MS, jobTypes: Object.keys(handlers) },
    "worker started",
  );
  loop.start();
}

/** `npm run worker -- betfair:smoke [--record]`: one-off live check, no database needed. */
async function betfairSmoke(args: string[]): Promise<void> {
  const env = exitOnInvalidEnv(() => loadWorkerEnv());
  const record = args.includes("--record");
  const recorder = createRecorder(fetch);
  const client = createBetfairClient({
    credentials: betfairCredentialsFromEnv(env),
    log: createLogger("betfair"),
    fetch: record ? recorder.fetch : fetch,
  });
  try {
    await runBetfairSmoke({
      client,
      out: (line) => console.log(line),
      now: () => new Date(),
      ...(record ? { record: writeFixture, take: recorder.take } : {}),
    });
  } finally {
    await client.logout();
  }
}

process.on("unhandledRejection", (reason) => {
  log.fatal(
    { error: reason instanceof Error ? reason.message : String(reason) },
    "unhandled rejection",
  );
  process.exit(1);
});

const [command, ...args] = process.argv.slice(2);
if (command === undefined) {
  main();
} else if (command === "betfair:smoke") {
  betfairSmoke(args).catch((error: unknown) => {
    log.error(
      { error: error instanceof Error ? error.message : String(error) },
      "betfair smoke failed",
    );
    process.exitCode = 1;
  });
} else {
  log.error({ command }, "unknown worker command (known: betfair:smoke)");
  process.exitCode = 2;
}
