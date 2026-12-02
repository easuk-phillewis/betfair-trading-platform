import { describe, expect, it, vi } from "vitest";
import { createDailyTask } from "./daily-task";

const at = (iso: string) => new Date(iso);

describe("daily task (partition maintenance)", () => {
  it("runs on the first tick, then not again the same UTC day", async () => {
    const run = vi.fn(async () => {});
    const task = createDailyTask(run);
    expect(await task.runIfDue(at("2026-12-05T08:00:00Z"))).toBe(true);
    expect(await task.runIfDue(at("2026-12-05T08:01:00Z"))).toBe(false);
    expect(await task.runIfDue(at("2026-12-05T23:59:59Z"))).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("runs again on the first tick of the next UTC day", async () => {
    const run = vi.fn(async () => {});
    const task = createDailyTask(run);
    await task.runIfDue(at("2026-12-05T23:59:00Z"));
    expect(await task.runIfDue(at("2026-12-06T00:00:00Z"))).toBe(true);
    expect(task.lastSuccessDay).toBe("2026-12-06");
  });

  it("uses the UTC day, not UK time (23:30 UTC on a BST evening is still the same UTC day)", async () => {
    const run = vi.fn(async () => {});
    const task = createDailyTask(run);
    await task.runIfDue(at("2026-07-01T00:30:00Z"));
    expect(await task.runIfDue(at("2026-07-01T23:30:00Z"))).toBe(false); // 00:30 BST on 2 July
  });

  it("retries on the next tick after a failure", async () => {
    const run = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("database down"))
      .mockResolvedValue(undefined);
    const task = createDailyTask(run);
    await expect(task.runIfDue(at("2026-12-05T08:00:00Z"))).rejects.toThrow("database down");
    expect(task.lastSuccessDay).toBeUndefined();
    expect(await task.runIfDue(at("2026-12-05T08:01:00Z"))).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
