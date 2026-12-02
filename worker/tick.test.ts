import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { createDailyTask } from "./daily-task";
import { FakeQueue } from "./jobs/fake-queue";
import { parseSettings } from "./settings";
import { createTick } from "./tick";

const silent = pino({ level: "silent" });

function setup(overrides: Partial<Parameters<typeof createTick>[0]> = {}) {
  const queue = new FakeQueue();
  const partitionRun = vi.fn(async () => {});
  const deps = {
    loadSettings: vi.fn(async () => parseSettings([])),
    queue,
    handlers: { REMATCH: vi.fn(async () => undefined) },
    partitions: createDailyTask(partitionRun),
    log: silent,
    shouldStop: () => false,
    now: () => new Date("2026-12-05T12:00:00Z"),
    ...overrides,
  };
  return { deps, queue, partitionRun, tick: createTick(deps) };
}

describe("worker tick", () => {
  it("loads settings once, releases stale jobs, runs maintenance and jobs", async () => {
    const { deps, queue, partitionRun, tick } = setup();
    const job = queue.add("REMATCH");
    const release = vi.spyOn(queue, "releaseStale");

    await tick(1);

    expect(deps.loadSettings).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(10);
    expect(partitionRun).toHaveBeenCalledTimes(1);
    expect(queue.get(job.id).status).toBe("SUCCEEDED");
  });

  it("runs partition maintenance once per day, not every tick", async () => {
    const { partitionRun, tick } = setup();
    await tick(1);
    await tick(2);
    expect(partitionRun).toHaveBeenCalledTimes(1);
  });

  it("keeps going when one step fails", async () => {
    const { queue, tick } = setup({
      partitions: createDailyTask(async () => {
        throw new Error("partition function failed");
      }),
    });
    vi.spyOn(queue, "releaseStale").mockRejectedValue(new Error("lock timeout"));
    const job = queue.add("REMATCH");

    await expect(tick(1)).resolves.toBeUndefined();
    expect(queue.get(job.id).status).toBe("SUCCEEDED");
  });
});
