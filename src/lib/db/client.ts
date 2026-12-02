import { loadWebEnv } from "@/lib/env";
import { createPrismaClient, type Db } from "./prisma";

// Prisma client for the web app, connected as app_web.
// Do not query user-owned tables with it directly: go through withUser() so RLS sees the user.

const globalForDb = globalThis as typeof globalThis & { webDb?: Db };

/** One client per process. Cached on globalThis so dev hot reload does not open new pools. */
export function getWebDb(): Db {
  globalForDb.webDb ??= createPrismaClient(loadWebEnv().DATABASE_URL_WEB);
  return globalForDb.webDb;
}
