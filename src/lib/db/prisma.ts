import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";

// Shared factory for the web and worker clients. Prisma 7 needs a driver adapter.
// Each app passes the connection string for its own role (app_web / app_worker),
// never the owner role in DATABASE_URL (CLAUDE.md rule 13).

export type Db = PrismaClient;
export type { Prisma } from "@/generated/prisma/client";

export function createPrismaClient(connectionString: string): Db {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}
