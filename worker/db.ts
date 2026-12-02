import { createPrismaClient, type Db } from "../src/lib/db/prisma";
import { loadWorkerEnv } from "../src/lib/env";

// Prisma client for the worker, connected as app_worker. The worker has no user session;
// its RLS policies allow all rows (Backend_Schema.md section 6).

let workerDb: Db | undefined;

export function getWorkerDb(): Db {
  workerDb ??= createPrismaClient(loadWorkerEnv().DATABASE_URL_WORKER);
  return workerDb;
}
