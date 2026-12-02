import { afterAll, describe, expect, it, vi } from "vitest";
import { createPrismaClient } from "../../src/lib/db/prisma";
import type { Tx } from "../../src/lib/db/with-user";
import { localDbUrls, rolledBack } from "../../src/test/db";
import { createMonthlyPartitions } from "../maintenance";
import { loadSettings, SETTING_KEYS } from "../settings";
import { createPgJobQueue } from "./queue";
import { runJobs, type JobLog } from "./runner";

// The real SQL (claim_next_job, release_stale_jobs, create_monthly_partitions) as app_worker.
// Every write is rolled back. Inside one transaction now() is fixed at the transaction start,
// so jobs are created with run_after in the past and retries are scheduled in the past too.

const { worker: workerUrl } = localDbUrls();
const log: JobLog = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const WORKER_ID = "test-worker:1";
const PAST = new Date("2000-01-01T00:00:00Z");

async function addJob(tx: Tx, data: Partial<Parameters<Tx["job"]["create"]>[0]["data"]> = {}) {
  return tx.job.create({ data: { type: "REMATCH", runAfter: PAST, priority: 0, ...data } });
}

describe.skipIf(!workerUrl)("job queue SQL (local PostgreSQL, app_worker)", () => {
  const worker = createPrismaClient(workerUrl ?? "");
  afterAll(() => worker.$disconnect());

  it("claims a job exactly once", async () => {
    const { jobId, first, second, row } = await rolledBack(worker, async (tx) => {
      const job = await addJob(tx);
      const queue = createPgJobQueue(tx, WORKER_ID);
      const first = await queue.claim(["REMATCH"]);
      const second = await queue.claim(["REMATCH"]);
      const row = await tx.job.findUniqueOrThrow({ where: { id: job.id } });
      return { jobId: job.id, first, second, row };
    });
    expect(first).toMatchObject({ id: jobId, type: "REMATCH", attempts: 1, maxAttempts: 3 });
    expect(second?.id).not.toBe(jobId);
    expect(row).toMatchObject({ status: "RUNNING", lockedBy: WORKER_ID, attempts: 1 });
  });

  it("does not claim types it was not asked for", async () => {
    const { got, status } = await rolledBack(worker, async (tx) => {
      const backtest = await addJob(tx, { type: "BACKTEST" });
      const got = await createPgJobQueue(tx, WORKER_ID).claim(["AI_DAILY_SUMMARY"]);
      const row = await tx.job.findUniqueOrThrow({ where: { id: backtest.id } });
      return { got: got?.id === backtest.id, status: row.status };
    });
    expect(got).toBe(false);
    expect(status).toBe("QUEUED");
  });

  it("retries a failing job until max_attempts, then marks it FAILED", async () => {
    const { row, calls } = await rolledBack(worker, async (tx) => {
      const job = await addJob(tx, { maxAttempts: 2 });
      const queue = createPgJobQueue(tx, WORKER_ID);
      let calls = 0;
      const handlers = {
        REMATCH: async () => {
          calls += 1;
          throw new Error("always fails");
        },
      };
      // Retries are scheduled in the past (see note above) so the next run can claim them.
      const options = { queue, handlers, log, now: () => PAST, retryDelayMs: () => 0, maxJobs: 1 };
      for (let run = 0; run < 3; run += 1) await runJobs(options); // the third run finds nothing
      const row = await tx.job.findUniqueOrThrow({ where: { id: job.id } });
      return { row, calls };
    });
    expect(calls).toBe(2);
    expect(row).toMatchObject({
      status: "FAILED",
      attempts: 2,
      error: "always fails",
      lockedBy: null,
    });
    expect(row.finishedAt).not.toBeNull();
  });

  it("stores the result of a successful job", async () => {
    const row = await rolledBack(worker, async (tx) => {
      const job = await addJob(tx);
      const queue = createPgJobQueue(tx, WORKER_ID);
      await runJobs({
        queue,
        handlers: { REMATCH: async () => ({ matched: 2 }) },
        log,
        maxJobs: 1,
      });
      return tx.job.findUniqueOrThrow({ where: { id: job.id } });
    });
    expect(row).toMatchObject({ status: "SUCCEEDED", result: { matched: 2 }, error: null });
  });

  it("releases stale jobs: re-queued if attempts remain, FAILED if not", async () => {
    const { released, retryable, exhausted } = await rolledBack(worker, async (tx) => {
      const old = new Date(Date.now() - 60 * 60_000);
      const stale = { status: "RUNNING" as const, lockedBy: "dead-worker", heartbeatAt: old };
      const a = await addJob(tx, { ...stale, attempts: 1, maxAttempts: 3 });
      const b = await addJob(tx, { ...stale, attempts: 3, maxAttempts: 3 });
      const released = await createPgJobQueue(tx, WORKER_ID).releaseStale(10);
      return {
        released,
        retryable: await tx.job.findUniqueOrThrow({ where: { id: a.id } }),
        exhausted: await tx.job.findUniqueOrThrow({ where: { id: b.id } }),
      };
    });
    expect(released).toBeGreaterThanOrEqual(2);
    expect(retryable).toMatchObject({ status: "QUEUED", lockedBy: null });
    expect(exhausted).toMatchObject({
      status: "FAILED",
      error: "Worker stopped responding; attempts exhausted",
    });
  });

  it("can run create_monthly_partitions(3)", async () => {
    const created = await rolledBack(worker, (tx) => createMonthlyPartitions(tx));
    expect(created).toBeGreaterThanOrEqual(0);
  });

  it("reads the real settings table (all 14 seeded keys, no problems)", async () => {
    const result = await loadSettings(worker);
    if (result.userId === null) return; // nobody has signed in on this database yet
    expect(result.problems).toEqual([]);
    expect(Object.keys(result.settings)).toEqual(SETTING_KEYS);
  });
});
