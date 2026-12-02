import type { JobType } from "../../src/generated/prisma/client";
import type { ClaimedJob, JobQueue, JobResult } from "./queue";

// Runs queued jobs: claims only the types it has handlers for (so jobs for features not built yet
// stay QUEUED), writes the result or the error, and retries with back-off until max_attempts.
// While a job runs it sends heartbeats, so release_stale_jobs() only frees jobs of a dead worker.

export type JobHandler = (job: ClaimedJob) => Promise<JobResult>;
export type JobHandlers = Partial<Record<JobType, JobHandler>>;

export type JobLog = {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
};

export type RunJobsOptions = {
  queue: JobQueue;
  handlers: JobHandlers;
  log: JobLog;
  /** Upper limit per tick, so a long queue never starves collection. */
  maxJobs?: number;
  heartbeatMs?: number;
  now?: () => Date;
  retryDelayMs?: (attempts: number) => number;
  /** Checked between jobs; true during shutdown. */
  shouldStop?: () => boolean;
};

export type RunJobsSummary = { succeeded: number; retried: number; failed: number };

const BASE_RETRY_MS = 30_000;
const MAX_RETRY_MS = 15 * 60_000;

/** 30 s, 60 s, 120 s ... capped at 15 minutes. `attempts` counts the attempt that just failed. */
export function defaultRetryDelayMs(attempts: number): number {
  return Math.min(BASE_RETRY_MS * 2 ** Math.max(0, attempts - 1), MAX_RETRY_MS);
}

const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function runJobs(options: RunJobsOptions): Promise<RunJobsSummary> {
  const {
    queue,
    handlers,
    log,
    maxJobs = 5,
    heartbeatMs = 60_000,
    now = () => new Date(),
    retryDelayMs = defaultRetryDelayMs,
    shouldStop = () => false,
  } = options;
  const types = Object.keys(handlers) as JobType[];
  const summary: RunJobsSummary = { succeeded: 0, retried: 0, failed: 0 };
  if (types.length === 0) return summary;

  for (let i = 0; i < maxJobs && !shouldStop(); i += 1) {
    const job = await queue.claim(types);
    if (!job) break;
    const handler = handlers[job.type];
    const context = { jobId: job.id, type: job.type, attempt: job.attempts };
    const beat = setInterval(() => {
      queue
        .heartbeat(job)
        .catch((e: unknown) =>
          log.warn({ ...context, error: describeError(e) }, "job heartbeat failed"),
        );
    }, heartbeatMs);

    try {
      if (!handler) throw new Error(`No handler for job type ${job.type}`);
      const result = await handler(job);
      if (!(await queue.complete(job, result)))
        log.warn(context, "job lock lost before completion");
      summary.succeeded += 1;
      log.info(context, "job succeeded");
    } catch (error) {
      const message = describeError(error);
      if (job.attempts >= job.maxAttempts) {
        await queue.fail(job, message);
        summary.failed += 1;
        log.error({ ...context, error: message }, "job failed, attempts used up");
      } else {
        const runAfter = new Date(now().getTime() + retryDelayMs(job.attempts));
        await queue.retryLater(job, message, runAfter);
        summary.retried += 1;
        log.warn({ ...context, error: message, runAfter }, "job failed, will retry");
      }
    } finally {
      clearInterval(beat);
    }
  }
  return summary;
}
