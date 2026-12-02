import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { serialiseBigInt } from "../serialise";
import { createPrismaClient, type Db } from "./prisma";
import { withUserOn, type Tx } from "./with-user";

// Integration tests against the local database (Step 0.5). They need DATABASE_URL_WEB and
// DATABASE_URL_WORKER from .env.local, and are skipped when those are not set (for example in CI).
//
// Price data, signals and ledgers cannot be updated or deleted (triggers), and no app role can
// DELETE, so tests never commit: every write happens in a transaction that is rolled back.

if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const webUrl = process.env.DATABASE_URL_WEB;
const workerUrl = process.env.DATABASE_URL_WORKER;

class Rollback extends Error {}

/** Runs fn in a transaction, then rolls it back. Returns fn's result. */
async function rolledBack<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let result: { value: T } | undefined;
  try {
    await db.$transaction(async (tx) => {
      result = { value: await fn(tx) };
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  if (!result) throw new Error("transaction produced no result");
  return result.value;
}

const setUser = (tx: Tx, userId: string) =>
  tx.$queryRaw`SELECT set_config('app.user_id', ${userId}, true)`;

const unique = () => randomUUID().slice(0, 8);

describe.skipIf(!webUrl || !workerUrl)("database access (local PostgreSQL)", () => {
  const web = createPrismaClient(webUrl ?? "");
  const worker = createPrismaClient(workerUrl ?? "");

  afterAll(async () => {
    await Promise.all([web.$disconnect(), worker.$disconnect()]);
  });

  /** The existing single user (worker sees all users), or a new one created inside `tx`. */
  async function userFor(tx: Tx): Promise<string> {
    const existing = await worker.user.findFirst({ select: { id: true } });
    if (existing) return existing.id;
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT upsert_user_on_signin(${`test-oid-${unique()}`}, 'test-tenant', 'test@example.com', 'Test') AS id`;
    const id = rows[0]?.id;
    if (!id) throw new Error("upsert_user_on_signin returned no id");
    return id;
  }

  describe("withUser", () => {
    it("sets app.user_id for the transaction only", async () => {
      const userId = randomUUID();
      const inside = await withUserOn(
        web,
        userId,
        (tx) => tx.$queryRaw<{ id: string | null }[]>`SELECT app_current_user_id()::text AS id`,
      );
      expect(inside[0]?.id).toBe(userId);

      const after = await web.$queryRaw<{ id: string | null }[]>`
        SELECT app_current_user_id()::text AS id`;
      expect(after[0]?.id).toBeNull();
    });

    it("rejects a user id that is not a UUID", async () => {
      await expect(withUserOn(web, "1 OR 1=1", async () => 1)).rejects.toThrow();
    });
  });

  describe("row-level security (app_web)", () => {
    it("hides user A's rows from another user and from a request with no user", async () => {
      const seen = await rolledBack(web, async (tx) => {
        const userA = await userFor(tx);
        await setUser(tx, userA);
        const name = `rls-test-${unique()}`;
        await tx.strategy.create({ data: { userId: userA, name } });

        const asA = await tx.strategy.count({ where: { name } });
        await setUser(tx, randomUUID());
        const asOtherUser = await tx.strategy.count({ where: { name } });
        await setUser(tx, "");
        const asNoUser = await tx.strategy.count({ where: { name } });
        return { asA, asOtherUser, asNoUser };
      });

      expect(seen).toEqual({ asA: 1, asOtherUser: 0, asNoUser: 0 });
    });

    it("refuses to write a row for a different user", async () => {
      await expect(
        rolledBack(web, async (tx) => {
          const userA = await userFor(tx);
          await setUser(tx, randomUUID());
          await tx.strategy.create({ data: { userId: userA, name: `rls-test-${unique()}` } });
        }),
      ).rejects.toThrow(/row-level security|permission denied/i);
    });
  });

  describe("market data", () => {
    /** Competition, event, market and one selection, created as the worker inside `tx`. */
    async function createMarket(tx: Tx) {
      const start = new Date(Date.now() + 2 * 60 * 60 * 1000);
      const competition = await tx.competition.create({
        data: { sport: "FOOTBALL", kind: "FOOTBALL_LEAGUE", name: `Test League ${unique()}` },
      });
      const event = await tx.event.create({
        data: {
          sport: "FOOTBALL",
          competitionId: competition.id,
          name: "Home v Away",
          scheduledStart: start,
        },
      });
      const market = await tx.market.create({
        data: { eventId: event.id, marketType: "MATCH_ODDS", marketStart: start },
      });
      const selection = await tx.selection.create({
        data: { marketId: market.id, role: "HOME", displayName: "Home" },
      });
      return { market, selection };
    }

    it("lets the worker insert a snapshot and a price, with a BigInt id", async () => {
      const result = await rolledBack(worker, async (tx) => {
        const { market, selection } = await createMarket(tx);
        const bet365 = await tx.bookmaker.findUniqueOrThrow({ where: { code: "bet365" } });
        const observedAt = new Date();
        const snapshot = await tx.marketSnapshot.create({
          data: { marketId: market.id, source: "ODDSCHECKER", observedAt, secondsToStart: 7200 },
        });
        await tx.bookmakerPrice.create({
          data: {
            observedAt,
            snapshotId: snapshot.id,
            selectionId: selection.id,
            bookmakerId: bet365.id,
            price: "2.50",
          },
        });
        const prices = await tx.bookmakerPrice.count({ where: { snapshotId: snapshot.id } });
        return { snapshot, prices };
      });

      expect(typeof result.snapshot.id).toBe("bigint");
      expect(result.prices).toBe(1);
      expect(serialiseBigInt({ id: result.snapshot.id }).id).toMatch(/^\d+$/);
    });

    // app_worker has no UPDATE grant on price tables; the prevent_mutation trigger is a second layer.
    it("blocks the worker from changing a price once written", async () => {
      await expect(
        rolledBack(worker, async (tx) => {
          const { market, selection } = await createMarket(tx);
          const bet365 = await tx.bookmaker.findUniqueOrThrow({ where: { code: "bet365" } });
          const observedAt = new Date();
          const snapshot = await tx.marketSnapshot.create({
            data: { marketId: market.id, source: "ODDSCHECKER", observedAt },
          });
          await tx.bookmakerPrice.create({
            data: {
              observedAt,
              snapshotId: snapshot.id,
              selectionId: selection.id,
              bookmakerId: bet365.id,
              price: "2.50",
            },
          });
          await tx.bookmakerPrice.updateMany({
            where: { snapshotId: snapshot.id },
            data: { price: "3.00" },
          });
        }),
      ).rejects.toThrow(/permission denied for table bookmaker_prices/i);
    });

    it("does not let app_web update or delete price rows", async () => {
      await expect(
        web.$executeRaw`UPDATE bookmaker_prices SET price = price WHERE false`,
      ).rejects.toThrow(/permission denied/i);
      await expect(
        web.$executeRaw`UPDATE exchange_prices SET last_traded_price = last_traded_price WHERE false`,
      ).rejects.toThrow(/permission denied/i);
      await expect(web.$executeRaw`DELETE FROM market_snapshots WHERE false`).rejects.toThrow(
        /permission denied/i,
      );
    });
  });
});
