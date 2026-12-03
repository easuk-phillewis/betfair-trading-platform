import type { Logger } from "pino";
import type { BetfairCollector } from "./collector/collect";
import type { DailyTask } from "./daily-task";
import type { JobQueue } from "./jobs/queue";
import { runJobs, type JobHandlers } from "./jobs/runner";
import type { SettingsResult } from "./settings";

// One worker cycle. Each step is isolated: a failure is logged and the next step still runs.
// Collection runs after discovery, with the settings loaded at the start of the tick.

export const STALE_JOB_TIMEOUT_MINUTES = 10;

export type TickDeps = {
  loadSettings: () => Promise<SettingsResult>;
  queue: JobQueue;
  handlers: JobHandlers;
  partitions: DailyTask;
  /** Betfair fixture discovery (Step 1.3): start-up, then daily. Absent in some tests. */
  discovery?: DailyTask;
  /** Betfair price collection, stop at the start and results (Step 1.4). Absent in some tests. */
  collector?: BetfairCollector;
  log: Logger;
  shouldStop: () => boolean;
  now?: () => Date;
};

export function createTick(deps: TickDeps): (tickNumber: number) => Promise<void> {
  const now = deps.now ?? (() => new Date());

  return async (tickNumber) => {
    const log = deps.log.child({ tick: tickNumber });
    const startedAt = Date.now();

    const step = async (name: string, fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (error) {
        log.error(
          { step: name, error: error instanceof Error ? error.message : String(error) },
          "tick step failed",
        );
      }
    };

    // Settings: read once and used for the whole tick.
    const { settings, problems } = await deps.loadSettings();
    if (problems.length > 0) log.warn({ problems }, "settings fell back to defaults");

    await step("release_stale_jobs", async () => {
      const released = await deps.queue.releaseStale(STALE_JOB_TIMEOUT_MINUTES);
      if (released > 0) log.warn({ released }, "released stale jobs");
    });

    await step("create_monthly_partitions", async () => {
      if (await deps.partitions.runIfDue(now())) log.info({}, "daily partition maintenance done");
    });

    const { discovery } = deps;
    if (discovery) {
      await step("betfair_discovery", async () => {
        await discovery.runIfDue(now());
      });
    }

    const { collector } = deps;
    if (collector) {
      await step("betfair_collection", () => collector.runTick(settings));
    }

    await step("jobs", async () => {
      const summary = await runJobs({
        queue: deps.queue,
        handlers: deps.handlers,
        log,
        shouldStop: deps.shouldStop,
      });
      if (summary.succeeded + summary.retried + summary.failed > 0) log.info(summary, "jobs run");
    });

    log.info(
      {
        ms: Date.now() - startedAt,
        intervalMinutes: settings["collection.default_interval_minutes"],
        finalHourIntervalMinutes: settings["collection.final_hour.enabled"]
          ? settings["collection.final_hour.interval_minutes"]
          : null,
      },
      "tick done",
    );
  };
}
