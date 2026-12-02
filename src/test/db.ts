import { existsSync } from "node:fs";
import type { Db } from "@/lib/db/prisma";
import type { Tx } from "@/lib/db/with-user";

// Helpers for integration tests against the local database (Step 0.5).
// Price data, signals and ledgers cannot be updated or deleted, and no app role can DELETE,
// so integration tests never commit: every write happens in a transaction that is rolled back.

/** Role connection strings from .env.local. Tests are skipped when these are undefined (CI). */
export function localDbUrls(): { web?: string; worker?: string } {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  return { web: process.env.DATABASE_URL_WEB, worker: process.env.DATABASE_URL_WORKER };
}

class Rollback extends Error {}

/** Runs fn in a transaction, then rolls it back. Returns fn's result. */
export async function rolledBack<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let result: { value: T } | undefined;
  try {
    await db.$transaction(
      async (tx) => {
        result = { value: await fn(tx) };
        throw new Rollback();
      },
      { timeout: 20_000 },
    );
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  if (!result) throw new Error("transaction produced no result");
  return result.value;
}
