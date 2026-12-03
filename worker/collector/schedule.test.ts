import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../settings";
import { collectionInterval, FINAL_SNAPSHOT_SECONDS, isDue } from "./schedule";

const START = new Date("2026-12-03T15:00:00Z");
const at = (iso: string) => new Date(`2026-12-03T${iso}Z`);
const due = (now: string, last: string | null, settings = DEFAULT_SETTINGS) =>
  isDue({ marketStart: START, lastObservedAt: last ? at(last) : null }, at(now), settings);

describe("collectionInterval", () => {
  it("is 30 minutes outside the final hour and 5 minutes inside it", () => {
    expect(collectionInterval(61 * 60, DEFAULT_SETTINGS)).toBe(30);
    expect(collectionInterval(60 * 60, DEFAULT_SETTINGS)).toBe(5);
  });

  it("uses the default interval when the final-hour setting is off", () => {
    const off = { ...DEFAULT_SETTINGS, "collection.final_hour.enabled": false };
    expect(collectionInterval(10 * 60, off)).toBe(30);
  });
});

describe("isDue", () => {
  it("takes the first snapshot straight away", () => {
    expect(due("09:13:20", null)).toBe(true);
  });

  it("collects once per 30-minute clock slot before the final hour", () => {
    expect(due("12:29:20", "12:00:20")).toBe(false);
    expect(due("12:30:20", "12:00:20")).toBe(true);
    expect(due("12:30:20", "12:30:10")).toBe(false);
  });

  it("collects every 5 minutes in the final hour", () => {
    expect(due("14:00:20", "13:30:20")).toBe(true);
    expect(due("14:04:20", "14:00:20")).toBe(false);
    expect(due("14:05:20", "14:00:20")).toBe(true);
  });

  it("takes one final snapshot in the last 90 seconds", () => {
    expect(due("14:58:40", "14:55:20")).toBe(true);
    expect(due("14:59:40", "14:58:40")).toBe(false);
    expect(FINAL_SNAPSHOT_SECONDS).toBeGreaterThan(60); // longer than one tick
  });

  it("never collects at or after the start", () => {
    expect(due("15:00:00", "14:30:00")).toBe(false);
    expect(due("15:02:00", null)).toBe(false);
  });
});
