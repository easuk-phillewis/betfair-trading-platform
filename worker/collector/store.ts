import type { StoreDb } from "../discovery/store";
import type { CollectionErrorType, ExchangeRow, SelectionStatus } from "./mapping";

// Database reads and writes for the Betfair price collector (Step 1.4), as app_worker.
// market_snapshots and exchange_prices are insert-only (the prevent_mutation trigger blocks
// UPDATE and DELETE). Market, event and selection rows are only ever flagged, never deleted.

// ---------- collection runs and errors ----------

export async function startRun(db: StoreDb, startedAt: Date, intervalMinutes: number) {
  const [row] = await db.$queryRaw<{ id: string }[]>`
    INSERT INTO collection_runs (source, trigger, status, started_at, interval_minutes)
    VALUES ('BETFAIR', 'SCHEDULED', 'RUNNING', ${startedAt}, ${intervalMinutes}::int)
    RETURNING id::text`;
  if (!row) throw new Error("collection run was not created");
  return row.id;
}

export type RunStatus = "SUCCESS" | "PARTIAL" | "FAILED";

export async function finishRun(
  db: StoreDb,
  runId: string,
  result: {
    status: RunStatus;
    finishedAt: Date;
    attempted: number;
    succeeded: number;
    errorSummary: string | null;
  },
) {
  await db.$executeRaw`
    UPDATE collection_runs
    SET status = ${result.status}::run_status, finished_at = ${result.finishedAt},
        markets_attempted = ${result.attempted}::int, markets_succeeded = ${result.succeeded}::int,
        error_summary = ${result.errorSummary}
    WHERE id = ${runId}::bigint`;
}

export async function recordError(
  db: StoreDb,
  error: {
    runId: string;
    marketId: string | null;
    type: CollectionErrorType;
    message: string;
    at: Date;
  },
) {
  await db.$executeRaw`
    INSERT INTO collection_errors (run_id, market_id, error_type, message, occurred_at)
    VALUES (${error.runId}::bigint, ${error.marketId}::uuid,
            ${error.type}::collection_error_type, ${error.message}, ${error.at})`;
}

// ---------- which markets to collect ----------

export type CollectableMarket = {
  marketId: string;
  betfairMarketId: string;
  sport: "FOOTBALL" | "HORSE_RACING";
  marketStart: Date;
  lastObservedAt: Date | null;
};

/** Betfair markets still being collected that have not started, with their last snapshot. */
export async function collectableMarkets(db: StoreDb, now: Date): Promise<CollectableMarket[]> {
  return db.$queryRaw<CollectableMarket[]>`
    SELECT m.id::text AS "marketId", m.betfair_market_id AS "betfairMarketId",
           e.sport::text AS sport, m.market_start AS "marketStart",
           (SELECT max(s.observed_at) FROM market_snapshots s
             WHERE s.market_id = m.id AND s.source = 'BETFAIR') AS "lastObservedAt"
    FROM markets m JOIN events e ON e.id = m.event_id
    WHERE m.betfair_market_id IS NOT NULL AND m.is_collecting AND m.status <> 'CLOSED'
      AND m.market_start > ${now}
    ORDER BY m.market_start`;
}

// ---------- snapshots ----------

export type SnapshotInput = {
  marketId: string;
  runId: string;
  observedAt: Date;
  secondsToStart: number;
  marketStatus: "OPEN" | "SUSPENDED" | "CLOSED";
  totalMatched: number | null;
  rows: ExchangeRow[];
};

/**
 * Inserts one market_snapshots row (source BETFAIR) and its exchange_prices rows. Call inside a
 * transaction so a snapshot is stored whole or not at all. Runners we do not know (added after
 * discovery) are skipped and counted.
 */
export async function insertSnapshot(
  tx: StoreDb,
  s: SnapshotInput,
): Promise<{ snapshotId: string; prices: number; unknownRunners: number }> {
  const [snapshot] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO market_snapshots (market_id, source, observed_at, run_id, seconds_to_start,
                                  market_status, total_matched)
    VALUES (${s.marketId}::uuid, 'BETFAIR', ${s.observedAt}, ${s.runId}::bigint,
            ${s.secondsToStart}::int, ${s.marketStatus}::market_status, ${s.totalMatched}::numeric)
    RETURNING id::text`;
  if (!snapshot) throw new Error("snapshot was not inserted");

  let prices = 0;
  for (const r of s.rows) {
    const [b1, b2, b3] = r.back;
    const [l1, l2, l3] = r.lay;
    prices += await tx.$executeRaw`
      INSERT INTO exchange_prices (
        observed_at, snapshot_id, selection_id, selection_status,
        back1_price, back1_size, back2_price, back2_size, back3_price, back3_size,
        lay1_price, lay1_size, lay2_price, lay2_size, lay3_price, lay3_size,
        last_traded_price, selection_matched)
      SELECT ${s.observedAt}, ${snapshot.id}::bigint, sel.id, ${r.selectionStatus}::selection_status,
             ${b1.price}::numeric, ${b1.size}::numeric, ${b2.price}::numeric, ${b2.size}::numeric,
             ${b3.price}::numeric, ${b3.size}::numeric,
             ${l1.price}::numeric, ${l1.size}::numeric, ${l2.price}::numeric, ${l2.size}::numeric,
             ${l3.price}::numeric, ${l3.size}::numeric,
             ${r.lastTradedPrice}::numeric, ${r.selectionMatched}::numeric
      FROM selections sel
      WHERE sel.market_id = ${s.marketId}::uuid
        AND sel.betfair_selection_id = ${r.betfairSelectionId}::bigint`;
  }
  return { snapshotId: snapshot.id, prices, unknownRunners: s.rows.length - prices };
}

// ---------- stopping at the start ----------

export type StartedMarket = { marketId: string; marketStart: Date };

export async function startedMarkets(db: StoreDb, now: Date): Promise<StartedMarket[]> {
  return db.$queryRaw<StartedMarket[]>`
    SELECT id::text AS "marketId", market_start AS "marketStart"
    FROM markets
    WHERE betfair_market_id IS NOT NULL AND is_collecting AND market_start <= ${now}`;
}

/**
 * Stops collection for a market that has started and records its final pre-start prices (the
 * last Betfair snapshot taken before the start) in selection_benchmarks. Call in a transaction.
 */
export async function stopAtStart(
  tx: StoreDb,
  market: StartedMarket,
  now: Date,
): Promise<{ stopped: boolean; benchmarks: number }> {
  const stopped = await tx.$executeRaw`
    UPDATE markets SET is_collecting = false
    WHERE id = ${market.marketId}::uuid AND is_collecting`;
  if (stopped === 0) return { stopped: false, benchmarks: 0 };

  await tx.$executeRaw`
    UPDATE events e
    SET status = CASE WHEN e.status = 'SCHEDULED' THEN 'STARTED'::event_status ELSE e.status END,
        collection_stopped_at = coalesce(e.collection_stopped_at, ${now})
    FROM markets m
    WHERE m.event_id = e.id AND m.id = ${market.marketId}::uuid`;

  const benchmarks = await tx.$executeRaw`
    INSERT INTO selection_benchmarks (selection_id, final_pre_start_back, final_pre_start_lay,
                                      final_pre_start_ltp, final_pre_start_at)
    SELECT x.selection_id, x.back1_price, x.lay1_price, x.last_traded_price, x.observed_at
    FROM (
      SELECT s.id, s.observed_at FROM market_snapshots s
      WHERE s.market_id = ${market.marketId}::uuid AND s.source = 'BETFAIR'
        AND s.observed_at <= ${market.marketStart}
      ORDER BY s.observed_at DESC LIMIT 1
    ) last
    JOIN exchange_prices x ON x.snapshot_id = last.id AND x.observed_at = last.observed_at
    ON CONFLICT (selection_id) DO UPDATE
      SET final_pre_start_back = EXCLUDED.final_pre_start_back,
          final_pre_start_lay = EXCLUDED.final_pre_start_lay,
          final_pre_start_ltp = EXCLUDED.final_pre_start_ltp,
          final_pre_start_at = EXCLUDED.final_pre_start_at
      WHERE selection_benchmarks.final_pre_start_at IS NULL`;
  return { stopped: true, benchmarks };
}

// ---------- results ----------

/** Look for results for this long after the start, then give up (logged by the caller). */
export const SETTLEMENT_LOOKBACK_HOURS = 72;

export type UnsettledMarket = {
  marketId: string;
  betfairMarketId: string;
  sport: "FOOTBALL" | "HORSE_RACING";
};

/** Started markets with no result yet. Markets voided before the start are excluded. */
export async function unsettledMarkets(db: StoreDb, now: Date): Promise<UnsettledMarket[]> {
  const since = new Date(now.getTime() - SETTLEMENT_LOOKBACK_HOURS * 3_600_000);
  return db.$queryRaw<UnsettledMarket[]>`
    SELECT m.id::text AS "marketId", m.betfair_market_id AS "betfairMarketId", e.sport::text AS sport
    FROM markets m JOIN events e ON e.id = m.event_id
    WHERE m.betfair_market_id IS NOT NULL AND NOT m.is_collecting AND m.settled_at IS NULL
      AND m.market_start <= ${now} AND m.market_start > ${since}
      AND e.status NOT IN ('POSTPONED', 'ABANDONED', 'CANCELLED')
    ORDER BY m.market_start`;
}

/** Stores BSPs that are not stored yet. Returns how many were written. */
export async function storeBsp(
  tx: StoreDb,
  marketId: string,
  prices: { betfairSelectionId: number; bsp: number }[],
  at: Date,
): Promise<number> {
  let stored = 0;
  for (const p of prices) {
    stored += await tx.$executeRaw`
      INSERT INTO selection_benchmarks (selection_id, bsp, bsp_captured_at)
      SELECT s.id, ${p.bsp}::numeric, ${at} FROM selections s
      WHERE s.market_id = ${marketId}::uuid AND s.betfair_selection_id = ${p.betfairSelectionId}::bigint
      ON CONFLICT (selection_id) DO UPDATE
        SET bsp = EXCLUDED.bsp, bsp_captured_at = EXCLUDED.bsp_captured_at
        WHERE selection_benchmarks.bsp IS NULL`;
  }
  return stored;
}

/** Sets a selection's final status unless it was a non-runner. Returns rows changed. */
export async function setSelectionResult(
  tx: StoreDb,
  marketId: string,
  betfairSelectionIds: number[],
  status: Exclude<SelectionStatus, "ACTIVE" | "REMOVED">,
  at: Date,
): Promise<number> {
  let changed = 0;
  for (const id of betfairSelectionIds) {
    changed += await tx.$executeRaw`
      UPDATE selections SET status = ${status}::selection_status, status_changed_at = ${at}
      WHERE market_id = ${marketId}::uuid AND betfair_selection_id = ${id}::bigint
        AND status NOT IN ('REMOVED', ${status}::selection_status)`;
  }
  return changed;
}

/** Non-runners: REMOVED with Betfair's removal time where given. Returns rows changed. */
export async function setRemoved(
  tx: StoreDb,
  marketId: string,
  removed: { betfairSelectionId: number; removedAt: Date | null }[],
  at: Date,
): Promise<number> {
  let changed = 0;
  for (const r of removed) {
    changed += await tx.$executeRaw`
      UPDATE selections SET status = 'REMOVED', status_changed_at = ${r.removedAt ?? at}
      WHERE market_id = ${marketId}::uuid AND betfair_selection_id = ${r.betfairSelectionId}::bigint
        AND status <> 'REMOVED'`;
  }
  return changed;
}

/** Any selection still ACTIVE in a void market becomes VOID. */
export async function voidActiveSelections(tx: StoreDb, marketId: string, at: Date) {
  return tx.$executeRaw`
    UPDATE selections SET status = 'VOID', status_changed_at = ${at}
    WHERE market_id = ${marketId}::uuid AND status = 'ACTIVE'`;
}

/** Closes and settles a market, and completes (or abandons) its event. */
export async function markSettled(
  tx: StoreDb,
  marketId: string,
  eventStatus: "COMPLETED" | "ABANDONED",
  at: Date,
) {
  await tx.$executeRaw`
    UPDATE markets SET status = 'CLOSED', closed_at = coalesce(closed_at, ${at}), settled_at = ${at}
    WHERE id = ${marketId}::uuid AND settled_at IS NULL`;
  await tx.$executeRaw`
    UPDATE events e SET status = ${eventStatus}::event_status
    FROM markets m
    WHERE m.event_id = e.id AND m.id = ${marketId}::uuid AND e.status IN ('SCHEDULED', 'STARTED')`;
}

/** Records a status change (OPEN, SUSPENDED, CLOSED) seen after the start. */
export async function setMarketStatus(
  tx: StoreDb,
  marketId: string,
  status: "OPEN" | "SUSPENDED" | "CLOSED",
  at: Date,
): Promise<boolean> {
  const changed = await tx.$executeRaw`
    UPDATE markets
    SET status = ${status}::market_status,
        closed_at = CASE WHEN ${status}::text = 'CLOSED' THEN coalesce(closed_at, ${at}) ELSE closed_at END
    WHERE id = ${marketId}::uuid AND status <> ${status}::market_status`;
  return changed > 0;
}
