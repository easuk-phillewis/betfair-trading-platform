import type { Prisma } from "../../src/lib/db/prisma";
import type { BookUpdate, DiscoveredMarket, DiscoveredSelection, Sport } from "./mapping";

// Database writes for fixture discovery, as app_worker. Every write is an upsert that changes a
// row only when a value differs, so running discovery twice creates and updates nothing the
// second time. Selection status changes go through the existing record_selection_status()
// trigger, which appends to selection_status_history. Nothing is deleted (rows are flagged).

export type StoreDb = Pick<Prisma.TransactionClient, "$queryRaw" | "$executeRaw">;
/** Runs fn in a transaction (production: db.$transaction; tests: the rolled-back test tx). */
export type InTransaction = <T>(fn: (tx: StoreDb) => Promise<T>) => Promise<T>;

export type FootballCompetition = { id: string; name: string; betfairCompetitionId: string | null };

export async function enabledFootballCompetitions(db: StoreDb): Promise<FootballCompetition[]> {
  return db.$queryRaw<FootballCompetition[]>`
    SELECT id::text, name, betfair_competition_id AS "betfairCompetitionId"
    FROM competitions
    WHERE sport = 'FOOTBALL' AND is_enabled
    ORDER BY name`;
}

export async function setBetfairCompetitionId(db: StoreDb, id: string, betfairId: string) {
  await db.$executeRaw`
    UPDATE competitions SET betfair_competition_id = ${betfairId}
    WHERE id = ${id}::uuid AND betfair_competition_id IS DISTINCT FROM ${betfairId}`;
}

/** The racecourse competition for a venue, created (enabled) on first sight (FD-01). */
export async function racecourse(
  db: StoreDb,
  venue: string,
): Promise<{ id: string; isEnabled: boolean; created: boolean }> {
  const inserted = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO competitions (sport, kind, name, country_code, is_enabled)
    VALUES ('HORSE_RACING', 'RACECOURSE', ${venue}, 'GB', true)
    ON CONFLICT (sport, name) DO NOTHING
    RETURNING id::text`;
  if (inserted[0]) return { id: inserted[0].id, isEnabled: true, created: true };
  const [row] = await db.$queryRaw<{ id: string; isEnabled: boolean }[]>`
    SELECT id::text, is_enabled AS "isEnabled" FROM competitions
    WHERE sport = 'HORSE_RACING' AND name = ${venue}`;
  if (!row) throw new Error(`racecourse ${venue} not found after insert`);
  return { ...row, created: false };
}

export type StoreResult = {
  eventCreated: boolean;
  eventUpdated: boolean;
  marketCreated: boolean;
  marketUpdated: boolean;
  selectionsCreated: number;
  selectionsUpdated: number;
};

/** Upserts one market with its event and selections. Call inside a transaction. */
export async function storeMarket(
  tx: StoreDb,
  market: DiscoveredMarket & { competitionId: string },
): Promise<StoreResult> {
  const result: StoreResult = {
    eventCreated: false,
    eventUpdated: false,
    marketCreated: false,
    marketUpdated: false,
    selectionsCreated: 0,
    selectionsUpdated: 0,
  };

  const [existing] = await tx.$queryRaw<{ marketId: string; eventId: string }[]>`
    SELECT id::text AS "marketId", event_id::text AS "eventId"
    FROM markets WHERE betfair_market_id = ${market.betfairMarketId}`;

  let marketId: string;
  if (existing) {
    marketId = existing.marketId;
    result.eventUpdated =
      (await tx.$executeRaw`
        UPDATE events SET name = ${market.eventName}, scheduled_start = ${market.scheduledStart}
        WHERE id = ${existing.eventId}::uuid
          AND (name, scheduled_start) IS DISTINCT FROM (${market.eventName}, ${market.scheduledStart}::timestamptz)`) >
      0;
    result.marketUpdated =
      (await tx.$executeRaw`
        UPDATE markets SET market_start = ${market.scheduledStart}, bsp_market = ${market.bspMarket}
        WHERE id = ${marketId}::uuid
          AND (market_start, bsp_market) IS DISTINCT FROM (${market.scheduledStart}::timestamptz, ${market.bspMarket})`) >
      0;
  } else {
    const event = await upsertEvent(tx, market);
    result.eventCreated = event.created;
    result.eventUpdated = event.updated;
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO markets (event_id, market_type, betfair_market_id, market_start, bsp_market)
      VALUES (${event.id}::uuid, ${market.marketType}::market_type, ${market.betfairMarketId},
              ${market.scheduledStart}, ${market.bspMarket})
      RETURNING id::text`;
    if (!row) throw new Error(`market ${market.betfairMarketId} was not inserted`);
    marketId = row.id;
    result.marketCreated = true;
  }

  for (const selection of market.selections) {
    const outcome = await upsertSelection(tx, marketId, selection);
    if (outcome === "created") result.selectionsCreated += 1;
    if (outcome === "updated") result.selectionsUpdated += 1;
  }
  return result;
}

async function upsertEvent(
  tx: StoreDb,
  market: DiscoveredMarket & { competitionId: string },
): Promise<{ id: string; created: boolean; updated: boolean }> {
  if (market.betfairEventId === null) {
    // A race: identified through its market, so a new market is always a new event.
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO events (sport, competition_id, name, scheduled_start)
      VALUES (${market.sport}::sport, ${market.competitionId}::uuid, ${market.eventName}, ${market.scheduledStart})
      RETURNING id::text`;
    if (!row) throw new Error("event was not inserted");
    return { id: row.id, created: true, updated: false };
  }

  // A match: identified by its Betfair event id.
  const [row] = await tx.$queryRaw<{ id: string; created: boolean }[]>`
    INSERT INTO events (sport, competition_id, name, scheduled_start, betfair_event_id)
    VALUES (${market.sport}::sport, ${market.competitionId}::uuid, ${market.eventName},
            ${market.scheduledStart}, ${market.betfairEventId})
    ON CONFLICT (betfair_event_id) DO UPDATE
      SET name = EXCLUDED.name, scheduled_start = EXCLUDED.scheduled_start
      WHERE (events.name, events.scheduled_start) IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.scheduled_start)
    RETURNING id::text, (xmax = 0) AS created`;
  if (row) return { id: row.id, created: row.created, updated: !row.created };
  // Unchanged: ON CONFLICT ... WHERE returned nothing.
  const [found] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text FROM events WHERE betfair_event_id = ${market.betfairEventId}`;
  if (!found) throw new Error(`event ${market.betfairEventId} not found`);
  return { id: found.id, created: false, updated: false };
}

async function upsertSelection(
  tx: StoreDb,
  marketId: string,
  s: DiscoveredSelection,
): Promise<"created" | "updated" | "unchanged"> {
  // Status is not touched here: it comes from the market book (toBookUpdate) and settlement.
  const rows = await tx.$queryRaw<{ created: boolean }[]>`
    INSERT INTO selections (market_id, role, display_name, betfair_selection_id, sort_priority,
                            cloth_number, stall_draw, jockey_name, trainer_name)
    VALUES (${marketId}::uuid, ${s.role}::selection_role, ${s.displayName}, ${s.betfairSelectionId}::bigint,
            ${s.sortPriority}::int, ${s.clothNumber}::smallint, ${s.stallDraw}::smallint,
            ${s.jockeyName}, ${s.trainerName})
    ON CONFLICT (market_id, betfair_selection_id) DO UPDATE
      SET role = EXCLUDED.role, display_name = EXCLUDED.display_name,
          sort_priority = EXCLUDED.sort_priority, cloth_number = EXCLUDED.cloth_number,
          stall_draw = EXCLUDED.stall_draw, jockey_name = EXCLUDED.jockey_name,
          trainer_name = EXCLUDED.trainer_name
      WHERE (selections.role, selections.display_name, selections.sort_priority,
             selections.cloth_number, selections.stall_draw, selections.jockey_name,
             selections.trainer_name)
        IS DISTINCT FROM
            (EXCLUDED.role, EXCLUDED.display_name, EXCLUDED.sort_priority, EXCLUDED.cloth_number,
             EXCLUDED.stall_draw, EXCLUDED.jockey_name, EXCLUDED.trainer_name)
    RETURNING (xmax = 0) AS created`;
  const [row] = rows;
  if (!row) return "unchanged";
  return row.created ? "created" : "updated";
}

export type UpcomingMarket = { betfairMarketId: string; sport: Sport };

/** Our Betfair markets that have not started yet and are still being collected. */
export async function upcomingBetfairMarkets(
  db: StoreDb,
  from: Date,
  to: Date,
): Promise<UpcomingMarket[]> {
  return db.$queryRaw<UpcomingMarket[]>`
    SELECT m.betfair_market_id AS "betfairMarketId", e.sport::text AS sport
    FROM markets m JOIN events e ON e.id = m.event_id
    WHERE m.betfair_market_id IS NOT NULL AND m.is_collecting AND m.status <> 'CLOSED'
      AND m.market_start > ${from} AND m.market_start <= ${to}
    ORDER BY m.market_start`;
}

export type BookResult = { statusChanged: boolean; nonRunners: number; voided: boolean };

/** Applies market status, non-runners and void-before-start from a book. Call in a transaction. */
export async function applyBookUpdate(
  tx: StoreDb,
  update: BookUpdate,
  sport: Sport,
  observedAt: Date,
): Promise<BookResult> {
  const id = update.betfairMarketId;
  let nonRunners = 0;
  for (const runner of update.removed) {
    nonRunners += await tx.$executeRaw`
      UPDATE selections s
      SET status = 'REMOVED', status_changed_at = ${runner.removedAt ?? observedAt}
      FROM markets m
      WHERE s.market_id = m.id AND m.betfair_market_id = ${id}
        AND s.betfair_selection_id = ${runner.betfairSelectionId}::bigint
        AND s.status <> 'REMOVED'`;
  }

  if (update.voidBeforeStart) {
    // Abandoned race or postponed match: stop collecting, keep the history, void the runners.
    const eventStatus = sport === "FOOTBALL" ? "POSTPONED" : "ABANDONED";
    const closed = await tx.$executeRaw`
      UPDATE markets SET status = 'CLOSED', closed_at = ${observedAt}, is_collecting = false
      WHERE betfair_market_id = ${id} AND status <> 'CLOSED'`;
    await tx.$executeRaw`
      UPDATE events e SET status = ${eventStatus}::event_status, collection_stopped_at = ${observedAt}
      FROM markets m
      WHERE m.event_id = e.id AND m.betfair_market_id = ${id} AND e.status = 'SCHEDULED'`;
    await tx.$executeRaw`
      UPDATE selections s SET status = 'VOID', status_changed_at = ${observedAt}
      FROM markets m
      WHERE s.market_id = m.id AND m.betfair_market_id = ${id} AND s.status = 'ACTIVE'`;
    return { statusChanged: closed > 0, nonRunners, voided: closed > 0 };
  }

  const changed = await tx.$executeRaw`
    UPDATE markets SET status = ${update.marketStatus}::market_status
    WHERE betfair_market_id = ${id} AND status <> ${update.marketStatus}::market_status`;
  return { statusChanged: changed > 0, nonRunners, voided: false };
}
