import { z } from "zod";
import { getWebDb } from "./client";
import type { Db, Prisma } from "./prisma";

// Every web database call runs inside a transaction that first sets app.user_id
// (CLAUDE.md rule 14). set_config(..., true) is transaction-local, so it is safe with pooling.
// Without it, app_current_user_id() is NULL and RLS returns no rows.

export type Tx = Prisma.TransactionClient;

const userIdSchema = z.uuid();

export async function withUserOn<T>(
  db: Db,
  userId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const id = userIdSchema.parse(userId);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.user_id', ${id}, true)`;
    return fn(tx);
  });
}

/** Runs `fn` as the given user on the web (app_web) client. */
export function withUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withUserOn(getWebDb(), userId, fn);
}
