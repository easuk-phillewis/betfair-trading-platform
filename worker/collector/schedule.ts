import type { WorkerSettings } from "../settings";

// When a market is due for a Betfair snapshot (Implementation Plan Step 1.4; DC-03, DC-04).
// Snapshots are aligned to clock slots (every 30 minutes on the hour and half hour, every 5
// minutes in the final hour) so that the Betfair and Oddschecker cycles land close together
// (DC-23). A market is due when its last snapshot is in an earlier slot than now. Step 1.8 adds
// back-off and stale-data tracking on top of this.

export type ScheduleSettings = Pick<
  WorkerSettings,
  | "collection.default_interval_minutes"
  | "collection.final_hour.enabled"
  | "collection.final_hour.window_minutes"
  | "collection.final_hour.interval_minutes"
>;

/**
 * One last snapshot is taken in the final 90 seconds before the start, so the final pre-start
 * prices are as close to the start as the 60-second tick allows. 90 s > one tick, so a tick
 * always falls inside the window.
 */
export const FINAL_SNAPSHOT_SECONDS = 90;

/** Minutes between snapshots for a market this many seconds before its start. */
export function collectionInterval(secondsToStart: number, settings: ScheduleSettings): number {
  const finalHour =
    settings["collection.final_hour.enabled"] &&
    secondsToStart <= settings["collection.final_hour.window_minutes"] * 60;
  return finalHour
    ? settings["collection.final_hour.interval_minutes"]
    : settings["collection.default_interval_minutes"];
}

const slot = (time: Date, minutes: number) => Math.floor(time.getTime() / (minutes * 60_000));

export const secondsBetween = (from: Date, to: Date) =>
  Math.round((to.getTime() - from.getTime()) / 1000);

export type ScheduledMarket = { marketStart: Date; lastObservedAt: Date | null };

/** True when the market should be snapshotted now. Never at or after the start. */
export function isDue(market: ScheduledMarket, now: Date, settings: ScheduleSettings): boolean {
  const secondsToStart = secondsBetween(now, market.marketStart);
  if (secondsToStart <= 0) return false;
  const last = market.lastObservedAt;
  if (!last) return true;

  if (secondsToStart <= FINAL_SNAPSHOT_SECONDS) {
    return secondsBetween(last, market.marketStart) > FINAL_SNAPSHOT_SECONDS;
  }
  const interval = collectionInterval(secondsToStart, settings);
  return slot(last, interval) < slot(now, interval);
}
