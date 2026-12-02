import { existsSync } from "node:fs";
import { defineConfig, env } from "prisma/config";

// Prisma 7 does not load .env files itself, and dotenv is excluded (Tech_Stack.md section 5).
// Load .env with Node's built-in loader when it exists. Variables already set in the
// environment (for example in CI or Azure) are not overwritten.
if (existsSync(".env")) process.loadEnvFile(".env");

// Prisma 7: the connection URL lives here, not in schema.prisma.
// DATABASE_URL must be a connection for the OWNER role (it runs migrations).
// The running apps use app_web / app_worker connection strings instead (see Backend_Schema.md).
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: env("DATABASE_URL") },
});
