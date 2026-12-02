# Betfair Trading Platform

Read these three documents before doing anything else. They are the source of truth:

- `Documents/Betfair_Trading_Platform_PRD.md`: what to build.
- `Documents/Tech_Stack.md`: exact libraries and versions to build it with.
- `Documents/Backend_Schema.md`: database tables, auth and authorisation, RLS, functions and triggers, and the `/api/v1` endpoint list.

## What this is
A single-user platform that collects bookmaker odds (Oddschecker) and Betfair Exchange prices on a schedule, stores them in PostgreSQL, and lets the user define, backtest and paper-trade strategies in a web dashboard. **Version 1 places no real bets.**

## Stack (exact versions are in Tech_Stack.md)
- Next.js 16 App Router, React 19, TypeScript 6 (strict), Tailwind 4, shadcn/ui
- PostgreSQL 18 on Azure, Prisma 7 with the pg driver adapter
- next-auth 4 with Microsoft Entra ID, stateless JWT, one allowed email
- Worker in TypeScript (`worker/`), Playwright for Oddschecker, built-in fetch for Betfair
- Claude API through `@anthropic-ai/sdk`: Haiku for matching, Opus for analysis
- npm, Node 26.14.0, Vitest, Playwright Test, ESLint 9, Prettier
- Azure Container Apps, Key Vault, Bicep, GitHub Actions

## Hard rules
1. **Do not add, remove or upgrade any dependency without asking Phil.** Versions in `package.json` are exact (no `^` or `~`).
2. **Never add a library under 2 years old or under 10,000 GitHub stars.** The only exceptions are listed in Tech_Stack.md section 4.
3. Do not re-add any library listed in Tech_Stack.md section 5.
4. If an install or build fails, stop and report it. Do not change versions to make it pass.
5. No secrets in code or in the repository. Secrets come from environment variables (Key Vault in Azure). Validate them at start-up with zod.
6. No real-money betting in v1. Paper trades are simulated records only.
7. Raw collected price data is immutable. Store corrections as separate records.
8. Store all timestamps in UTC. Display UK time (`Europe/London`) in the UI.
9. AI output may explain and suggest. It must never change backtest figures or place a bet. Validate all structured AI output with zod.
10. Strategy 1 (bet365 sharp-pricing) and its hit and ROI definitions are in PRD section 9. Follow them exactly.

## Database rules (details in Backend_Schema.md)
11. **The SQL files in `prisma/migrations/` are the source of truth for the database.** `prisma/schema.prisma` mirrors them. Prisma cannot model the partitions, triggers, RLS or views.
12. **Never run `prisma migrate dev` or `prisma db push`.** Do not use the `db:migrate` script. Write new migrations by hand (a new folder with `migration.sql`) and apply them with `npm run db:deploy`. Change the SQL first, then update `schema.prisma` to match.
13. **Three database roles.** The web app connects as `app_web`, the worker as `app_worker`, and only migrations use the owner role. Passwords come from environment variables, never from code or migrations.
14. **Every web database call runs inside a transaction that first sets `app.user_id`** (`set_config('app.user_id', userId, true)`), using one shared `withUser()` helper. Without it, RLS returns no rows.
15. **Do not UPDATE or DELETE market snapshots or prices, signals, strategy versions, ledger or audit rows.** Database triggers block it. Strategies are removed with the `deleted_at` flag.
16. **The worker calls `SELECT create_monthly_partitions(3)` once a day.** Do not create price partitions any other way.
17. `market_snapshots.id` and `signals.id` are BigInt. Return them as strings in API responses.
18. First sign-in goes through `upsert_user_on_signin()`. It enforces the single-user rule, so do not insert into `users` directly.

## Layout
- `src/`: Next.js app (`src/app`, `src/lib`, `src/components`)
- `worker/`: collectors, matching, tick loop, strategy engine, alerts
- `prisma/`: `schema.prisma` and the SQL migrations (partitioned tables, triggers, RLS and views are hand-written SQL). `prisma.config.ts` is in the repo root.
- `infra/`: Bicep files
- `Documents/`: PRD, tech stack, other documents. Do not put code here.

## Commands
- `npm run dev`, `npm run build`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:e2e`
- `npm run db:generate`, `npm run db:deploy` (do not use `db:migrate`, see rule 12)
- `npm run worker`

## Known first checks
- Run `npx prisma generate` right after install and report the result. It could not be tested when the stack was verified.
- Then create a local PostgreSQL database, set `DATABASE_URL` to the owner role, run `npm run db:deploy`, and report the result. The five migrations were tested on PostgreSQL 16, not 18, so say which version you used.
- Confirm the Docker base image tag `node:26.14.0-bookworm-slim` exists before the first image build.

## Style
- TypeScript strict mode. No `any` without a comment explaining why.
- Next.js 16: `params`, `searchParams`, `cookies()` and `headers()` are async. There is no `next lint`.
- Keep functions small. Write Vitest tests for the strategy engine, matching and backtest maths.
