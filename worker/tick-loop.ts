// The worker's heartbeat: run `tick` now, then every `intervalMs` (Tech_Stack.md section 7:
// one-minute tick loop, no scheduling library). Ticks never overlap: if a tick overruns the
// interval, the next one starts as soon as it finishes. A failing tick is reported and the loop
// carries on, so one bad cycle never stops collection.

export type TickLoop = {
  start(): void;
  /** Stops scheduling new ticks and resolves once the tick in progress (if any) has finished. */
  stop(): Promise<void>;
  readonly ticks: number;
};

export type TickLoopOptions = {
  intervalMs: number;
  tick: (tickNumber: number) => Promise<void>;
  onError: (error: unknown, tickNumber: number) => void;
};

export function createTickLoop({ intervalMs, tick, onError }: TickLoopOptions): TickLoop {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: Promise<void> | undefined;
  let stopped = false;
  let started = false;
  let ticks = 0;

  const runTick = async (): Promise<void> => {
    timer = undefined;
    if (stopped) return;
    const startedAt = Date.now();
    ticks += 1;
    const tickNumber = ticks;
    current = tick(tickNumber).catch((error: unknown) => onError(error, tickNumber));
    await current;
    current = undefined;
    if (stopped) return;
    const wait = Math.max(0, startedAt + intervalMs - Date.now());
    timer = setTimeout(() => void runTick(), wait);
  };

  return {
    start() {
      if (started) return;
      started = true;
      void runTick();
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      await current;
    },
    get ticks() {
      return ticks;
    },
  };
}
