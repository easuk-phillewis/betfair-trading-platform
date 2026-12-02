import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, loadSettings, parseSettings, SETTING_KEYS } from "./settings";

describe("worker settings", () => {
  it("has defaults for all 14 keys seeded by seed_default_settings()", () => {
    expect(SETTING_KEYS).toHaveLength(14);
    expect(DEFAULT_SETTINGS).toMatchObject({
      "collection.default_interval_minutes": 30,
      "collection.final_hour.enabled": true,
      "collection.final_hour.window_minutes": 60,
      "collection.final_hour.interval_minutes": 5,
      "commission.rate": 0.05,
      "backtest.default_fill_model": "CONSERVATIVE",
    });
  });

  it("uses values from the table over the defaults", () => {
    const { settings, problems } = parseSettings([
      { key: "collection.default_interval_minutes", value: 15 },
      { key: "collection.final_hour.enabled", value: false },
    ]);
    expect(settings["collection.default_interval_minutes"]).toBe(15);
    expect(settings["collection.final_hour.enabled"]).toBe(false);
    expect(settings["collection.final_hour.interval_minutes"]).toBe(5);
    expect(problems).toEqual([]);
  });

  it("falls back to the default for an invalid value, and reports it", () => {
    const { settings, problems } = parseSettings([
      { key: "collection.default_interval_minutes", value: 0 },
      { key: "commission.rate", value: "five percent" },
    ]);
    expect(settings["collection.default_interval_minutes"]).toBe(30);
    expect(settings["commission.rate"]).toBe(0.05);
    expect(problems).toEqual([
      "collection.default_interval_minutes: invalid value, using the default",
      "commission.rate: invalid value, using the default",
    ]);
  });

  it("ignores keys it does not know", () => {
    expect(parseSettings([{ key: "something.new", value: 1 }]).problems).toEqual([]);
  });

  it("uses defaults before anyone has signed in", async () => {
    const db = {
      user: { findFirst: vi.fn(async () => null) },
      setting: { findMany: vi.fn(async () => []) },
    };
    const result = await loadSettings(db);
    expect(result.userId).toBeNull();
    expect(result.settings).toEqual(DEFAULT_SETTINGS);
    expect(db.setting.findMany).not.toHaveBeenCalled();
  });

  it("reads the single user's rows", async () => {
    const db = {
      user: { findFirst: vi.fn(async () => ({ id: "user-1" })) },
      setting: {
        findMany: vi.fn(async () => [{ key: "alerts.max_per_hour", value: 3 }]),
      },
    };
    const result = await loadSettings(db);
    expect(db.setting.findMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
      select: { key: true, value: true },
    });
    expect(result.settings["alerts.max_per_hour"]).toBe(3);
  });
});
