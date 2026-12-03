import { z } from "zod";

// Zod schemas for the Betfair responses we use (CLAUDE.md rule 5: responses parsed with zod).
// Only the fields the platform needs are kept; unknown fields are dropped.

export const EVENT_TYPE_FOOTBALL = "1";
export const EVENT_TYPE_HORSE_RACING = "7";

/** Betfair sends some SP prices as the strings "NaN" or "Infinity". Those become null. */
const price = z
  .union([z.number(), z.string()])
  .transform((value) => {
    const n = typeof value === "number" ? value : Number(value);
    return Number.isFinite(n) ? n : null;
  })
  .nullable()
  .optional();

const isoDate = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

// ---------- identity (login, keepAlive) ----------
export const sessionResponseSchema = z.object({
  token: z.string().optional().default(""),
  status: z.string(),
  error: z.string().optional().default(""),
});
export type SessionResponse = z.output<typeof sessionResponseSchema>;

// ---------- betting API errors ----------
export const apiErrorSchema = z.object({
  detail: z
    .object({
      APINGException: z
        .object({ errorCode: z.string(), errorDetails: z.string().optional() })
        .optional(),
    })
    .optional(),
  faultstring: z.string().optional(),
});

// ---------- listCompetitions ----------
export const competitionResultSchema = z.object({
  competition: z.object({ id: z.string(), name: z.string() }),
  marketCount: z.number().int(),
  competitionRegion: z.string().optional(),
});
export type CompetitionResult = z.output<typeof competitionResultSchema>;

// ---------- listEvents ----------
export const eventSchema = z.object({
  id: z.string(),
  name: z.string(),
  countryCode: z.string().optional(),
  timezone: z.string().optional(),
  venue: z.string().optional(),
  openDate: isoDate,
});

export const eventResultSchema = z.object({
  event: eventSchema,
  marketCount: z.number().int(),
});
export type EventResult = z.output<typeof eventResultSchema>;

// ---------- listMarketCatalogue ----------
export const runnerCatalogSchema = z.object({
  selectionId: z.number().int(),
  runnerName: z.string(),
  handicap: z.number(),
  sortPriority: z.number().int(),
  /** Racing: CLOTH_NUMBER, STALL_DRAW, JOCKEY_NAME, TRAINER_NAME and so on. Values may be null. */
  metadata: z.record(z.string(), z.string().nullable()).optional(),
});
export type RunnerCatalog = z.output<typeof runnerCatalogSchema>;

export const marketCatalogueSchema = z.object({
  marketId: z.string(),
  marketName: z.string(),
  marketStartTime: isoDate.optional(),
  totalMatched: z.number().optional(),
  description: z
    .object({
      marketType: z.string().optional(),
      bspMarket: z.boolean().optional(),
      bettingType: z.string().optional(),
      turnInPlayEnabled: z.boolean().optional(),
    })
    .optional(),
  runners: z.array(runnerCatalogSchema).optional().default([]),
  eventType: z.object({ id: z.string(), name: z.string() }).optional(),
  competition: z.object({ id: z.string(), name: z.string() }).optional(),
  event: eventSchema.partial({ openDate: true }).optional(),
});
export type MarketCatalogue = z.output<typeof marketCatalogueSchema>;

// ---------- listMarketBook ----------
export const MARKET_STATUSES = ["INACTIVE", "OPEN", "SUSPENDED", "CLOSED"] as const;
export const RUNNER_STATUSES = [
  "ACTIVE",
  "WINNER",
  "LOSER",
  "PLACED",
  "REMOVED_VACANT",
  "REMOVED",
  "HIDDEN",
] as const;

const priceSize = z.object({ price: z.number(), size: z.number() });

export const runnerBookSchema = z.object({
  selectionId: z.number().int(),
  handicap: z.number(),
  status: z.enum(RUNNER_STATUSES),
  adjustmentFactor: z.number().optional(),
  lastPriceTraded: z.number().optional(),
  totalMatched: z.number().optional(),
  removalDate: isoDate.optional(),
  sp: z.object({ nearPrice: price, farPrice: price, actualSP: price }).optional(),
  ex: z
    .object({
      availableToBack: z.array(priceSize).optional().default([]),
      availableToLay: z.array(priceSize).optional().default([]),
      tradedVolume: z.array(priceSize).optional().default([]),
    })
    .optional(),
});
export type RunnerBook = z.output<typeof runnerBookSchema>;

export const marketBookSchema = z.object({
  marketId: z.string(),
  /** True with a delayed app key. The platform needs live prices (DC-20). */
  isMarketDataDelayed: z.boolean(),
  status: z.enum(MARKET_STATUSES),
  betDelay: z.number().optional(),
  inplay: z.boolean().optional(),
  complete: z.boolean().optional(),
  numberOfWinners: z.number().int().optional(),
  numberOfRunners: z.number().int().optional(),
  numberOfActiveRunners: z.number().int().optional(),
  totalMatched: z.number().optional(),
  totalAvailable: z.number().optional(),
  lastMatchTime: isoDate.optional(),
  version: z.number().optional(),
  runners: z.array(runnerBookSchema).optional().default([]),
});
export type MarketBook = z.output<typeof marketBookSchema>;
