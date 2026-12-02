import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTickLoop, type TickLoop } from "./tick-loop";

const MINUTE = 60_000;

/** stop() waits for the tick in progress, which may be sleeping on a fake timer: let it finish. */
async function stopAndDrain(loop: TickLoop): Promise<void> {
  const stopped = loop.stop();
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  await stopped;
}

describe("tick loop (fake clock)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ticks immediately, then once a minute", async () => {
    const times: string[] = [];
    const loop = createTickLoop({
      intervalMs: MINUTE,
      tick: async () => void times.push(new Date().toISOString().slice(11, 19)),
      onError: () => {},
    });
    loop.start();
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    await loop.stop();
    expect(times).toEqual(["12:00:00", "12:01:00", "12:02:00", "12:03:00"]);
  });

  it("keeps a steady cadence when a tick takes part of the interval", async () => {
    const times: number[] = [];
    const loop = createTickLoop({
      intervalMs: MINUTE,
      tick: async () => {
        times.push(Date.now());
        await new Promise((resolve) => setTimeout(resolve, 20_000));
      },
      onError: () => {},
    });
    loop.start();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    await stopAndDrain(loop);
    const start = new Date("2026-12-05T12:00:00Z").getTime();
    expect(times.slice(0, 3)).toEqual([start, start + MINUTE, start + 2 * MINUTE]);
  });

  it("never overlaps: an overrunning tick delays the next one instead", async () => {
    let running = 0;
    let maxRunning = 0;
    const starts: number[] = [];
    const loop = createTickLoop({
      intervalMs: MINUTE,
      tick: async () => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        starts.push(Date.now());
        await new Promise((resolve) => setTimeout(resolve, 90_000));
        running -= 1;
      },
      onError: () => {},
    });
    loop.start();
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    await stopAndDrain(loop);
    expect(maxRunning).toBe(1);
    // The next tick starts as soon as the overrunning one ends (setTimeout(0) waits 1 ms in Node).
    const gaps = starts.slice(1).map((t, i) => t - (starts[i] ?? 0));
    expect(gaps).toHaveLength(2);
    expect(gaps.every((gap) => gap >= 90_000 && gap < 90_100)).toBe(true);
  });

  it("reports a failing tick and carries on", async () => {
    const errors: number[] = [];
    let calls = 0;
    const loop = createTickLoop({
      intervalMs: MINUTE,
      tick: async () => {
        calls += 1;
        if (calls === 1) throw new Error("database down");
      },
      onError: (_error, tick) => errors.push(tick),
    });
    loop.start();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    await loop.stop();
    expect(errors).toEqual([1]);
    expect(calls).toBe(3);
  });

  it("stop() waits for the tick in progress and then schedules no more", async () => {
    let finished = false;
    let calls = 0;
    const loop = createTickLoop({
      intervalMs: MINUTE,
      tick: async () => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10_000));
        finished = true;
      },
      onError: () => {},
    });
    loop.start();
    await vi.advanceTimersByTimeAsync(1_000);

    const stopped = loop.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    await stopped;
    expect(finished).toBe(true);

    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(calls).toBe(1);
    expect(loop.ticks).toBe(1);
  });

  it("ignores a second start()", async () => {
    let calls = 0;
    const loop = createTickLoop({
      intervalMs: MINUTE,
      tick: async () => void calls++,
      onError: () => {},
    });
    loop.start();
    loop.start();
    await vi.advanceTimersByTimeAsync(0);
    await loop.stop();
    expect(calls).toBe(1);
  });
});
