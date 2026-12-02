// A task that runs once per UTC day: on the first tick after start-up, then on the first tick of
// each new UTC day. If it fails it is tried again on the next tick. Restarting the worker runs it
// again, so daily tasks must be safe to repeat (create_monthly_partitions() is).

export type DailyTask = {
  /** Runs the task if it has not succeeded yet today (UTC). Returns true if it ran and succeeded. */
  runIfDue(now: Date): Promise<boolean>;
  readonly lastSuccessDay: string | undefined;
};

const utcDay = (date: Date) => date.toISOString().slice(0, 10);

export function createDailyTask(run: () => Promise<void>): DailyTask {
  let lastSuccessDay: string | undefined;
  return {
    async runIfDue(now) {
      const today = utcDay(now);
      if (lastSuccessDay === today) return false;
      await run();
      lastSuccessDay = today;
      return true;
    },
    get lastSuccessDay() {
      return lastSuccessDay;
    },
  };
}
