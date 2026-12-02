import { z } from "zod";

// The worker reads the user's settings table once per tick (Implementation Plan Step 1.1).
// Defaults match seed_default_settings() in migration 20261202000003, so the worker behaves the
// same before the first sign-in (no user, no rows) as after it. A row with an invalid value is
// ignored in favour of the default, and reported.

const minutes = z.number().int().min(1).max(1440);

const definitions = {
  "collection.default_interval_minutes": minutes.default(30),
  "collection.final_hour.enabled": z.boolean().default(true),
  "collection.final_hour.window_minutes": minutes.default(60),
  "collection.final_hour.interval_minutes": minutes.default(5),
  "data.stale_after_intervals": z.number().int().min(1).max(100).default(2),
  "commission.rate": z.number().min(0).max(1).default(0.05),
  "backtest.default_fill_model": z
    .enum(["CONSERVATIVE", "STANDARD", "OPTIMISTIC"])
    .default("CONSERVATIVE"),
  "backtest.min_trades_for_confidence": z.number().int().min(1).default(30),
  "alerts.email_to": z.string().default(""),
  "alerts.max_per_hour": z.number().int().min(0).default(10),
  "paper.default_stake_mode": z.enum(["FIXED", "PERCENT_OF_BANK"]).default("FIXED"),
  "paper.default_stake_value": z.number().positive().default(10),
  "paper.default_starting_bank": z.number().positive().default(1000),
  "ui.timezone": z.string().default("Europe/London"),
} as const;

type Definitions = typeof definitions;
export type SettingKey = keyof Definitions;
export type WorkerSettings = { [K in SettingKey]: z.output<Definitions[K]> };

export const SETTING_KEYS = Object.keys(definitions) as SettingKey[];

const isSettingKey = (key: string): key is SettingKey => Object.hasOwn(definitions, key);

export type SettingsResult = { settings: WorkerSettings; problems: string[] };

/** Builds settings from table rows. Unknown keys are ignored; invalid values fall back to defaults. */
export function parseSettings(
  rows: ReadonlyArray<{ key: string; value: unknown }>,
): SettingsResult {
  const byKey = new Map(rows.filter((row) => isSettingKey(row.key)).map((r) => [r.key, r.value]));
  const problems: string[] = [];
  const settings = {} as Record<SettingKey, unknown>;

  for (const key of SETTING_KEYS) {
    const schema: z.ZodType = definitions[key];
    const parsed = schema.safeParse(byKey.get(key));
    if (parsed.success) {
      settings[key] = parsed.data;
    } else {
      problems.push(`${key}: invalid value, using the default`);
      settings[key] = schema.parse(undefined);
    }
  }
  return { settings: settings as WorkerSettings, problems };
}

export const DEFAULT_SETTINGS: WorkerSettings = parseSettings([]).settings;

type SettingsDb = {
  user: {
    findFirst(args: {
      orderBy: { createdAt: "asc" };
      select: { id: true };
    }): Promise<{ id: string } | null>;
  };
  setting: {
    findMany(args: {
      where: { userId: string };
      select: { key: true; value: true };
    }): Promise<{ key: string; value: unknown }[]>;
  };
};

/** Reads the single user's settings (the worker's RLS policy sees all rows). */
export async function loadSettings(
  db: SettingsDb,
): Promise<SettingsResult & { userId: string | null }> {
  const user = await db.user.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!user) return { ...parseSettings([]), userId: null };
  const rows = await db.setting.findMany({
    where: { userId: user.id },
    select: { key: true, value: true },
  });
  return { ...parseSettings(rows), userId: user.id };
}
