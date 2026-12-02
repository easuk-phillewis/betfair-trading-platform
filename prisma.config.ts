import { defineConfig, env } from "prisma/config";

// Prisma 7: the connection URL lives here, not in schema.prisma.
// DATABASE_URL must be a connection for the OWNER role (it runs migrations).
// The running apps use app_web / app_worker connection strings instead (see Backend_Schema.md).
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: env("DATABASE_URL") },
});
