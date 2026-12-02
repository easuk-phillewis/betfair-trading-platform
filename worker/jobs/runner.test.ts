import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeQueue } from "./fake-queue";
import { defaultRetryDelayMs, runJobs, type JobLog } from "./runner";

const log: JobLog = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

describe("job runner", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs a job once and stores its result", async () => {
    const queue = new FakeQueue();
    const job = queue.add("REMATCH");
    const handler = vi.fn(async () => ({ matched: 4 }));

    const summary = await runJobs({ queue, handlers: { REMATCH: handler }, log });
    await runJobs({ queue, handlers: { REMATCH: handler }, log });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(summary).toEqual({ succeeded: 1, retried: 0, failed: 0 });
    expect(queue.get(job.id)).toMatchObject({ status: "SUCCEEDED", result: { matched: 4 } });
  });

  it("claims only job types it has a handler for", async () => {
    const queue = new FakeQueue();
    const backtest = queue.add("BACKTEST");
    const rematch = queue.add("REMATCH");
    await runJobs({ queue, handlers: { REMATCH: async () => undefined }, log });
    expect(queue.get(backtest.id).status).toBe("QUEUED");
    expect(queue.get(rematch.id).status).toBe("SUCCEEDED");
  });

  it("claims nothing when there are no handlers", async () => {
    const queue = new FakeQueue();
    const claim = vi.spyOn(queue, "claim");
    queue.add("BACKTEST");
    await runJobs({ queue, handlers: {}, log });
    expect(claim).not.toHaveBeenCalled();
  });

  it("retries a failing job with back-off, then fails it at max_attempts", async () => {
    const queue = new FakeQueue();
    const job = queue.add("REMATCH", { maxAttempts: 3 });
    const handler = vi.fn(async () => {
      throw new Error("Betfair timeout");
    });
    const handlers = { REMATCH: handler };

    expect(await runJobs({ queue, handlers, log })).toEqual({
      succeeded: 0,
      retried: 1,
      failed: 0,
    });
    expect(queue.get(job.id)).toMatchObject({
      status: "QUEUED",
      attempts: 1,
      error: "Betfair timeout",
    });
    expect(queue.get(job.id).runAfter).toBe(Date.now() + 30_000);

    // Not due yet: nothing is claimed.
    await runJobs({ queue, handlers, log });
    expect(handler).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(30_000);
    expect(await runJobs({ queue, handlers, log })).toEqual({
      succeeded: 0,
      retried: 1,
      failed: 0,
    });
    expect(queue.get(job.id).runAfter).toBe(Date.now() + 60_000);

    vi.advanceTimersByTime(60_000);
    expect(await runJobs({ queue, handlers, log })).toEqual({
      succeeded: 0,
      retried: 0,
      failed: 1,
    });
    expect(queue.get(job.id)).toMatchObject({ status: "FAILED", attempts: 3 });

    vi.advanceTimersByTime(60 * 60_000);
    await runJobs({ queue, handlers, log });
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it("succeeds on a retry", async () => {
    const queue = new FakeQueue();
    const job = queue.add("REMATCH");
    const handler = vi
      .fn<() => Promise<undefined>>()
      .mockRejectedValueOnce(new Error("flaky"))
      .mockResolvedValue(undefined);
    await runJobs({ queue, handlers: { REMATCH: handler }, log, retryDelayMs: () => 0 });
    await runJobs({ queue, handlers: { REMATCH: handler }, log, retryDelayMs: () => 0 });
    expect(queue.get(job.id)).toMatchObject({ status: "SUCCEEDED", attempts: 2 });
  });

  it("sends heartbeats while a long job runs", async () => {
    const queue = new FakeQueue();
    queue.add("BACKTEST");
    const handler = () => new Promise<undefined>((resolve) => setTimeout(resolve, 5 * 60_000));
    const run = runJobs({ queue, handlers: { BACKTEST: handler }, log, heartbeatMs: 60_000 });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await run;
    expect(queue.heartbeats).toBe(4); // at 1, 2, 3 and 4 minutes; the job ends at 5
  });

  it("runs at most maxJobs per call and stops when asked to", async () => {
    const queue = new FakeQueue();
    for (let i = 0; i < 4; i += 1) queue.add("REMATCH");
    const handler = vi.fn(async () => undefined);
    await runJobs({ queue, handlers: { REMATCH: handler }, log, maxJobs: 2 });
    expect(handler).toHaveBeenCalledTimes(2);

    await runJobs({ queue, handlers: { REMATCH: handler }, log, shouldStop: () => true });
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("releases a job whose worker died, and fails it once attempts are used up", async () => {
    const queue = new FakeQueue();
    const retryable = queue.add("REMATCH", {
      status: "RUNNING",
      attempts: 1,
      heartbeatAt: Date.now(),
    });
    const exhausted = queue.add("REMATCH", {
      status: "RUNNING",
      attempts: 3,
      heartbeatAt: Date.now(),
    });
    const healthy = queue.add("REMATCH");
    const claimed = await queue.claim(["REMATCH"]); // the only QUEUED job is `healthy`
    if (!claimed) throw new Error("expected to claim the healthy job");

    vi.advanceTimersByTime(11 * 60_000);
    await queue.heartbeat(claimed); // its worker is alive
    expect(await queue.releaseStale(10)).toBe(2);
    expect(queue.get(retryable.id).status).toBe("QUEUED");
    expect(queue.get(exhausted.id).status).toBe("FAILED");
    expect(queue.get(healthy.id).status).toBe("RUNNING");
  });
});

describe("defaultRetryDelayMs", () => {
  it("doubles from 30 seconds and stops at 15 minutes", () => {
    expect([1, 2, 3, 4, 5, 6, 10].map(defaultRetryDelayMs)).toEqual([
      30_000, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000,
    ]);
  });
});
