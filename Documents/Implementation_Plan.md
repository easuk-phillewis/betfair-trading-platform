# Betfair Trading Platform: Implementation Plan

Version 1.0 · 2 December 2026 · Owner: Phil · Target: MVP complete **Friday 18 December 2026**

This is the build sequence for Claude Code. Read it with `CLAUDE.md`, `Betfair_Trading_Platform_PRD.md`, `Tech_Stack.md` and `Backend_Schema.md`. Where this plan and those documents disagree, stop and ask Phil.

## 1. Decisions this plan is built on

| Decision | Choice |
|---|---|
| Betfair API | Live app key available |
| Where it runs first | **Local on Phil's Windows PC** (local PostgreSQL, `npm run worker`). Azure deployment is Phase 6 |
| MVP scope | Everything: collection, price history, strategy builder, backtester, paper trading, P&L, email alerts and the four AI features |
| Plan format | Phases of small steps. Each step is one Claude Code session and ends with a pass/fail gate |

## 2. Rules for every step

1. Do one step at a time, in order. Do not start a step until the previous gate has passed.
2. Every step ends by running `npm run typecheck`, `npm run lint` and `npm test`, plus the step's own gate. All must pass.
3. Commit to Git after each passing step, message `Step N.N: <title>`.
4. If a gate fails and the fix needs a new or changed dependency, a changed schema, or a change to a requirement, **stop and ask Phil**. Do not work around it (`CLAUDE.md` rules 1 to 4).
5. Never edit applied migrations. New database changes are a new migration folder (`CLAUDE.md` rule 12).
6. Write Vitest tests for the strategy engine, matching and backtest maths as they are built. Use recorded fixtures for Betfair and Oddschecker responses, never live calls in tests.
7. Report at the end of each step: what was built, gate result, anything unexpected.

## 3. Things only Phil can do (blocking items)

| # | Task | Needed by | Blocks |
|---|---|---|---|
| A | Confirm the Betfair live app key, and whether login will use username and password only or also a client certificate. Put `BETFAIR_APP_KEY`, `BETFAIR_USERNAME`, `BETFAIR_PASSWORD` (and the cert files if used) in `.env.local` | 3 Dec | Step 1.2 |
| B | Install PostgreSQL locally (target version 18, otherwise note the version) and create the owner login | 3 Dec | Step 0.5 |
| C | Create the GitHub repository and give Claude Code access | 3 Dec | Step 0.1 |
| D | Create an Entra app registration for sign-in. Redirect URI `http://localhost:3000/api/auth/callback/azure-ad`. Provide client id, secret, tenant id | 4 Dec | Step 0.7 |
| E | Create an Anthropic API key (`ANTHROPIC_API_KEY`) | 8 Dec | Step 5.1 |
| F | Provide working SMTP details for alert emails (Azure Communication Services Email over SMTP, or any SMTP service) | 14 Dec | Step 4.5 |
| G | Create the Azure resource group and subscription access, and ask for quota for PostgreSQL Flexible Server and Container Apps (long lead, start early) | 8 Dec | Phase 6 |
| H | Decide whether to pay for a proxy or scraping service if Oddschecker blocks scraping (see Step 1.5) | 5 Dec | Step 1.6 |

## 4. Phase overview

| Phase | Milestone | Target | Result |
|---|---|---|---|
| 0 | M0 Foundations | Fri 4 Dec | Project builds, database runs locally, sign-in works |
| 1 | M1 Collect | Tue 8 Dec | Both collectors, matching and scheduling running. **Data starts accumulating** |
| 2 | M2 See the data | Fri 11 Dec | Settings, data health, matching review, events and price charts |
| 3 | M3 Test | Tue 15 Dec | Strategy engine, builder, backtester, results screen |
| 4 | M4 Paper trade and alert | Thu 17 Dec | Live opportunities, paper trades, P&L, email alerts |
| 5 | AI features | Thu 17 Dec (time-boxed) | Matching suggestions, backtest explanation, strategy drafting, daily summary |
| 6 | Deploy | Fri 18 Dec | Running on Azure |
| 7 | M5 Harden | Fri 18 Dec | Backups, monitoring, security check, handover |

**Warning on dates:** 16 days is tight for this scope. Section 7 gives the cut order. Collection (Phase 1) is never cut and is never delayed for UI work.

---

## Phase 0: Foundations

### Step 0.1 Repository and install
- Work in `C:\Phil\Claude Code\Betfair Trading`. Initialise Git and connect the remote.
- Create `package.json` exactly as in `Tech_Stack.md` section 8.6 (no `db:migrate` script), `.npmrc`, `.nvmrc` (`26.14.0`), `.gitignore` (include `.env*`, `node_modules`, `src/generated`), `.env.example`.
- Create the folders `src/`, `worker/`, `prisma/`, `infra/`.
- Run `npm install`.
- **Gate:** `npm ls` shows no invalid or missing peers; `node -v` is 26.14.0 (if not, stop and report).

### Step 0.2 Prisma generate
- Run `npx prisma generate` with the existing `prisma/schema.prisma` and `prisma.config.ts`.
- **Gate:** client generated into `src/generated/prisma`. Report the result (this was never tested). If it fails, stop and report; do not change versions.

### Step 0.3 Tooling configuration
- Add `tsconfig.json` (strict), `next.config.ts`, `postcss.config.mjs`, `eslint.config.mjs`, `vitest.config.ts`, `.prettierrc`, `playwright.config.ts`, a minimal `src/app/layout.tsx` and `page.tsx`.
- Add scripts: `dev`, `build`, `lint`, `typecheck`, `test`, `test:e2e`, `worker` (runs `worker/index.ts` with `tsx`), `db:generate`, `db:deploy`.
- Add a GitHub Actions workflow that runs install, typecheck, lint, test, build.
- **Gate:** `npm run typecheck`, `lint`, `test` (one placeholder test), `build` all pass.

### Step 0.4 Config and logging
- `src/lib/env.ts`: a zod schema for all variables in `Tech_Stack.md` section 10. Separate schemas for web and worker so each only requires what it uses. The process exits with a clear message if one is missing.
- `src/lib/logger.ts`: pino with JSON output (use `pino` only; `pino-pretty` is excluded).
- `src/lib/time.ts`: helpers for UTC storage and `Europe/London` display (date-fns).
- **Gate:** unit tests for env validation (missing variable fails, valid passes).

### Step 0.5 Local database
- Create the database, then run the migrations as the owner role: `npm run db:deploy`.
- Set passwords for `app_web`, `app_worker`, `app_readonly` (a one-off SQL script kept outside Git, values in `.env.local`).
- Add the three connection strings to `.env.example` (names only).
- **Gate:** all five migrations apply; `SELECT create_monthly_partitions(3)` returns a count; connect as each role and confirm `app_web` cannot `DELETE` from `events`. Report the PostgreSQL version used.

### Step 0.6 Database access layer
- `src/lib/db/client.ts`: Prisma client with `@prisma/adapter-pg` for the web role. `worker/db.ts`: the same for the worker role.
- `src/lib/db/with-user.ts`: `withUser(userId, fn)` runs `fn` in a transaction that first calls `set_config('app.user_id', userId, true)`. All web queries on user-owned tables go through it.
- A small `serialiseBigInt` helper for API output.
- **Gate:** integration tests against the local database: a row written as user A is invisible to a different user id, and invisible with no `app.user_id`; the worker role can insert a snapshot; `app_web` cannot update a price row.

### Step 0.7 Authentication
- next-auth 4, Azure AD provider, JWT sessions. The `signIn` callback checks the tenant id and `ALLOWED_EMAIL`, then calls `upsert_user_on_signin()`. The user id goes into the JWT.
- `requireUser()` helper for route handlers and server components; `proxy.ts` redirects signed-out requests to sign-in. `/api/health` is public.
- A blank signed-in home page and a sign-out button.
- **Gate:** manual check by Phil: sign-in works, a different account is refused. Automated: unit tests for the `signIn` callback decision logic and `requireUser()`.

**M0 gate (Fri 4 Dec):** everything above passes and is committed.

---

## Phase 1: Collection (the priority)

### Step 1.1 Worker skeleton
- `worker/index.ts`: a tick loop every 60 seconds with graceful shutdown on SIGINT and SIGTERM.
- Settings loader (reads the `settings` table with defaults and caches for the tick).
- Job runner: calls `claim_next_job()`, dispatches by job type, writes result or error, calls `release_stale_jobs()` each tick.
- Daily maintenance: `SELECT create_monthly_partitions(3)`.
- **Gate:** tests for the tick scheduler with a fake clock and for the job runner (job claimed once, failure retried up to `max_attempts`, stale job released).

### Step 1.2 Betfair client
- `worker/betfair/client.ts` using built-in `fetch` (or `node:https` if a client certificate is needed): login, keep-alive and automatic re-login on session expiry, `listCompetitions`, `listEvents`, `listMarketCatalogue`, `listMarketBook` (best 3 back and lay, last traded, total matched, status), and result lookup from the market book status and runner status (WINNER, LOSER, REMOVED).
- Respect rate limits and data-request weight (batch markets, limit per call).
- All credentials from env. Responses parsed with zod.
- Record real responses as fixtures (strip secrets) for tests.
- **Gate:** tests against fixtures; one live smoke script `npm run worker -- betfair:smoke` that logs in and prints the next Premier League fixtures. Phil confirms it prints real fixtures.

### Step 1.3 Fixture discovery (Betfair side)
- Daily job plus startup run: for enabled competitions, find upcoming events and markets. Football: Premier League `MATCH_ODDS`. Racing: `WIN` market for every UK meeting (use country filter GB, create racecourse competitions on first sight, all enabled by default).
- Create `events`, `markets`, `selections` (runner names, cloth number, draw, jockey, trainer where present) and `selection_status_history` through the existing triggers. Handle abandoned and non-runner updates.
- **Gate:** run against the live API; the database shows the next days' Premier League matches and UK races with correct selections. Tests for idempotency (running twice creates no duplicates).

### Step 1.4 Betfair price collector
- For markets due on the schedule, call `listMarketBook` and insert one `market_snapshots` row (source BETFAIR) plus `exchange_prices` rows in a single transaction, with a `collection_runs` row per cycle and `collection_errors` on failure.
- Capture market status changes, final result (winner, losers), BSP, and final pre-start prices into `selection_benchmarks`. Stop collecting at the start (`is_collecting = false`, `collection_stopped_at`), keep the history.
- **Gate:** a 30-minute live run produces snapshots at the expected times; data is inspectable in SQL; settled markets get results.

### Step 1.5 Oddschecker reconnaissance and adapter interface
- Define the `OddsSource` adapter interface (DC-08): `fetchMarket(event, market) → { prices: [{ selectionKey, bookmakerCode, price, state }], fetchedAt }`.
- **Spike:** with Playwright (Chromium, visible), load a Premier League match page and a UK race page on Oddschecker from Phil's PC. Write down in `Documents/Oddschecker_Notes.md`: URL patterns, how to list fixtures, how prices are laid out, how suspended or missing prices appear, bookmaker codes (fill `bookmakers.oddschecker_code` in a new migration, including bet365), and whether it is blocked.
- **Decision gate (needs Phil, item H):** if scraping works reliably from Phil's PC, continue. If it is blocked, stop and choose a proxy, a scraping service, or a paid odds API behind the adapter. Do not build around blocks without asking.

### Step 1.6 Oddschecker collector
- Playwright collector implementing the adapter: one browser context reused across a cycle, polite delays, timeouts, retry with back-off, optional proxy from `SCRAPER_PROXY_URL`.
- Parse prices into decimal odds. Store `PRICED`, `SUSPENDED` or `NO_PRICE` distinctly (never 0). Always capture bet365.
- Layout-change detection (DC-07): if a page that normally returns prices returns none, record a `LAYOUT_CHANGED` error and do not store empty data.
- Insert `market_snapshots` (source ODDSCHECKER) plus `bookmaker_prices`.
- **Gate:** parser tests on saved HTML fixtures; a live 30-minute run stores bet365 and other bookmakers' prices for several markets; a deliberately broken fixture triggers the layout error.

### Step 1.7 Matching
- Name normalisation and rule-based matching of Oddschecker events and selections to Betfair events and selections (team and horse names, course names, start-time tolerance). Aliases from `participant_aliases` are applied first.
- Write results to `match_candidates` with status `AUTO_ACCEPTED` (confidence at or above a threshold setting), `PENDING` (needs review) or no match. Unmatched events are excluded from strategies (FD-06).
- Manual confirmations create reusable aliases (FD-05).
- **Gate:** tests with a set of real name pairs ("Man Utd", "Manchester United"; horse names with country suffixes); a live run matches the day's Premier League and racing cards with the unmatched ones listed as `PENDING`.

### Step 1.8 Scheduling and resilience
- Schedule logic: default every 30 minutes; in the final hour every 5 minutes (settings: interval, window, on/off). Compute due markets each tick so Betfair and Oddschecker cycles stay close in time (DC-23).
- Failure handling: retry with back-off, stale-data tracking (no successful snapshot for N intervals), per-source status.
- **Gate:** scheduler unit tests across the 30-minute to 5-minute boundary and the stop at the start; a two-hour live run with no manual intervention.

### Step 1.9 Soak test and "data starts"
- Run `npm run worker` for 24 hours. Check: no gaps larger than the interval, errors logged with reasons, matched share is reasonable, database growth is as expected.
- **Gate (M1, Tue 8 Dec):** Phil agrees collection is healthy. **From this point, keep the worker running continuously.** Gaps cost backtest data that cannot be recovered. If Phil's PC sleeps, set Windows to never sleep while plugged in, or bring Phase 6's worker deployment forward.

---

## Phase 2: See the data

### Step 2.1 Web shell
- App layout (desktop only, dark mode toggle), shadcn components, sidebar with the eight screens from PRD 8.6, TanStack Query provider, UK time display helper.
- API conventions: Zod validation, `application/problem+json` errors, cursor pagination, BigInt as strings.
- **Gate:** every route renders behind sign-in; `npm run build` passes.

### Step 2.2 Settings screen and API
- `GET /api/v1/settings`, `PATCH /api/v1/settings/{key}`, `GET/PATCH /api/v1/competitions`. Screen for intervals, final-hour window, commission, fill model, stale limit, alert email, whitelist toggles, Betfair and proxy status (status only, never the secrets).
- **Gate:** changing a setting is picked up by the worker on its next tick; an audit row is written.

### Step 2.3 Data health screen
- `GET /api/v1/health/collection` using `v_data_health`: last successful run per source, failure counts by type, data gaps, unmatched events, staleness.
- **Gate:** screen reflects a deliberately stopped worker (turns red after two missed intervals).

### Step 2.4 Matching review screen
- List `PENDING` candidates with source name, candidate Betfair name, confidence. Confirm, reject or pick a different target; creates aliases.
- **Gate:** confirming a match makes the next collection cycle use it, and the alias is reused.

### Step 2.5 Events and price history
- Event list with filters. Event page with an ECharts line chart: bet365, other bookmakers, and Betfair back, lay and last traded over time, with zoom, pan, and bet365 highlighted. Time-to-start axis option.
- `GET /api/v1/events`, `/events/{id}`, `/markets/{id}/prices`.
- **Gate:** a day's collected data renders correctly and quickly (under 2 seconds for one market), and the chart shows bet365 against the exchange.

**M2 gate (Fri 11 Dec).**

---

## Phase 3: Test

### Step 3.1 Strategy definition schema
- A Zod schema for strategy JSON: scope (sport, market, competitions), conditions (AND/OR tree) over the PRD 8.3 operands, trade definition, exit rule. Every numeric threshold is a named parameter. Validation rules (SB-07). Definition hash for versioning.
- **Gate:** tests for valid, invalid and empty definitions; Strategy 1 expressed in the schema.

### Step 3.2 Strategy engine
- Pure functions: given the Oddschecker prices and the nearest earlier Betfair prices for a market, return the signals. Includes "sole lowest price", percentage difference, time to start, price change over a window, matched volume and liquidity. Exclude unmatched events.
- Use the verified detection logic from `Backend_Schema.md` section 9 as the reference result for Strategy 1.
- **Gate:** thorough tests including ties for lowest price (not "sole"), suspended and missing prices ignored, exactly 25% gap qualifies.

### Step 3.3 Trade simulator and fill models
- Entry: back at the Betfair back price; leave a lay at bet365's price; hit means the lay is matched before the start; unmatched settles unhedged on the actual result. Commission default 5%. Fill models CONSERVATIVE, STANDARD, OPTIMISTIC exactly as PRD 9.5. Stake modes FIXED and PERCENT_OF_BANK.
- Metrics: trades, hits, hit rate, gross and net P&L, commission, ROI, confidence intervals (Wilson for hit rate, bootstrap or normal approximation for ROI), sample-size warning below the minimum trades setting.
- **Gate:** worked-example tests by hand-calculated values for hedged win, hedged loss, unhedged win, unhedged loss and void; results differ sensibly between the three fill models on the same data.

### Step 3.4 Backtest runner
- `BACKTEST` job: reads data in time order using the indexes in `Backend_Schema.md`, writes `signals`, `simulated_trades` and a `backtest_runs` row per fill model under one `run_group_id`, with the settings snapshot. Reproducible: the same version, range and settings give identical results (BT-09).
- **Gate:** run twice on the same data gives identical numbers; runs on a month of data finish in reasonable time (report the timing); results match an independent SQL check on a sample.

### Step 3.5 Strategy and backtest API
- Strategies CRUD with versions and soft delete, `POST /api/v1/backtests`, `GET /backtests`, `/backtests/{id}`, `/backtests/{id}/trades`, plus signal drill-down to the exact snapshots (BT-07).
- **Gate:** API tests including RLS isolation and validation errors as problem+json.

### Step 3.6 Strategy builder screen
- First deliver a Strategy 1 template form with every parameter editable, saved as a new version. Then the general rule builder (condition rows, AND/OR groups, operand pickers, live validation) if time allows (see cut order).
- **Gate:** Phil creates Strategy 1 from the template, changes the 25% gap, and sees a new version.

### Step 3.7 Backtest results screen
- Run button with date range, results for all three fill models side by side with the settings in use, hit rate, ROI, trade count, sample warning, confidence ranges, equity curve, signal list with drill-down, and breakdowns (competition, sport, odds range, time-to-start bucket). CSV export.
- **Gate (M3, Tue 15 Dec):** a backtest on the data collected so far runs from the UI and every number can be traced to its source snapshots.

---

## Phase 4: Paper trade and alert

### Step 4.1 Live evaluation
- After each collection cycle the worker evaluates all ACTIVE strategies on the newest snapshot pair and writes `signals` (source LIVE). Flag stale inputs (age over the stale limit) as "unsafe to trust" (LM-07).
- **Gate:** a live signal is created once per opportunity, not once per cycle (dedupe), with the snapshot references filled in.

### Step 4.2 Live opportunities screen
- Table of current signals: strategy, event, selection, prices, gap, time to start, data age, stale flag. Sortable and filterable, refreshing on a short interval. `GET /api/v1/opportunities`.
- **Gate:** matches the worker's signals; stale ones are clearly marked.

### Step 4.3 Paper trades and settlement
- A LIVE signal on a paper-enabled strategy creates a PAPER `simulated_trades` row using the strategy's fill model and stake. The worker updates trades as later snapshots arrive (lay matched or not before the start) and settles when the market closes, writing `paper_bank_ledger` entries and the balance.
- **Gate:** a paper trade for a finished market settles correctly against the recorded result; ledger balance equals starting bank plus settled P&L.

### Step 4.4 Trades and P&L screen
- Blotter and P&L by strategy, sport, day and week, before and after commission, CSV export. `GET /api/v1/trades`, `/pnl`.
- **Gate:** totals equal the ledger and the trade table.

### Step 4.5 Email alerts
- nodemailer over SMTP. Opportunity alerts (per-strategy toggle, hourly cap with suppression recorded), collection-failure and stale-data alerts, a test-email button. Every send is an `alert_events` row.
- **Gate:** Phil receives a test email and an opportunity email with a working link; the 11th alert in an hour is suppressed.

**M4 gate (Thu 17 Dec).**

---

## Phase 5: AI features (time-boxed to one day)

All calls use `@anthropic-ai/sdk`, models from env, structured output validated with Zod, every call logged to `ai_usage_log`. AI may explain and suggest only; it never changes figures or places bets (`CLAUDE.md` rule 9).

- **Step 5.1 Matching suggestions (Haiku):** for `PENDING` candidates, suggest a match with confidence; stored as result, confidence and model only. Phil still confirms.
- **Step 5.2 Backtest explanation (Opus):** a plain-English reading of a run's numbers, limitations and sample warnings, saved on the run.
- **Step 5.3 Strategy drafting (Opus):** natural language to a strategy definition, validated against the Step 3.1 schema, saved as an `AI_DRAFT` version for Phil to review.
- **Step 5.4 Daily summary (Opus):** one summary per day of collection health, signals and paper P&L.
- **Gate:** each feature works from the UI; invalid model output is rejected and reported, not saved; spend is visible in `ai_usage_log`.

---

## Phase 6: Deploy to Azure

### Step 6.1 Containers
- Dockerfile for `web` (Next.js standalone) and `worker` (Node base image plus `npx playwright install --with-deps chromium`). Confirm the base image tag `node:26.14.0-bookworm-slim` exists first; if not, stop and ask.
- **Gate:** both images build and run locally against the local database.

### Step 6.2 Infrastructure as code
- Bicep in `infra/`: Container Apps environment, `web` app and always-on `worker` (minimum 1 replica), Azure Database for PostgreSQL 18 Flexible Server (private access), Key Vault with secret references, Container Registry, Log Analytics, Azure Communication Services Email.
- **Gate:** `what-if` deployment reviewed with Phil before any resources are created.

### Step 6.3 Deploy pipeline
- GitHub Actions: build, test, push images, run `prisma migrate deploy` as the owner role, deploy Container Apps. Secrets in GitHub and Key Vault only.
- Set the three database role passwords out-of-band and store them in Key Vault.
- Update the Entra app registration with the production redirect URI and `NEXTAUTH_URL`.
- **Gate:** the migrations apply to Azure PostgreSQL 18 (report any difference from the PG16 tests); sign-in works on the production URL over HTTPS.

### Step 6.4 Cut over collection
- Start the Azure worker, confirm it is collecting for a full cycle, then stop the local worker. Move the local data across (a one-off `pg_dump` of the price tables and reference data, restored with the owner role) so history is not lost.
- **Gate:** no gap in snapshots across the cut-over; row counts match.

---

## Phase 7: Harden and release

### Step 7.1 Backups and restore
- Enable and confirm automated backups; perform one restore test into a scratch server and run a count check.
- **Gate:** restore succeeds and counts match.

### Step 7.2 Monitoring
- Log Analytics queries and alerts: worker down, no snapshots for N minutes, error spikes. Email alerts already cover collection failure.
- **Gate:** stopping the worker triggers an email within the stale limit.

### Step 7.3 Security check
- Confirm: no secrets in the repository or logs; database not public; HTTPS only; only the allowed email and tenant can sign in; `app_web` cannot delete or alter market data; kill switch on and live betting off; v2 endpoints return 501.
- **Gate:** checklist signed off by Phil.

### Step 7.4 End-to-end smoke tests
- Playwright tests for sign-in redirect, settings change, backtest run and the opportunities screen, against the deployed app or a local build.
- **Gate:** `npm run test:e2e` passes.

### Step 7.5 Handover
- Update `README.md` (run, deploy, restore, add a competition, rotate a secret), `Documents/Tech_Stack.md` if any versions changed, and `CLAUDE.md` for anything learned. List known limitations (about 10 days of data at release, so Strategy 1 profitability is not yet answerable).
- **Gate (M5, Fri 18 Dec):** MVP release.

---

## 5. Dependencies between steps

```
0.1 → 0.2 → 0.3 → 0.4 → 0.5 → 0.6 → 0.7
                         0.5 → 1.1 → 1.2 → 1.3 → 1.4 → 1.8 → 1.9
                                     1.5 → 1.6 ────────→ 1.7 ┘
1.9 → 2.x (web needs data to show)       1.1/0.7 → 2.1 → 2.2–2.5
3.1 → 3.2 → 3.3 → 3.4 → 3.5 → 3.6, 3.7
3.2 + 3.3 + 1.8 → 4.1 → 4.2, 4.3 → 4.4 ;  4.5 needs item F
1.7 → 5.1 ;  3.7 → 5.2 ;  3.1 → 5.3 ;  4.x → 5.4
All → 6.x → 7.x
```

Parallel work is possible after Step 1.1: the Betfair path (1.2 to 1.4) and the Oddschecker path (1.5 to 1.6) are independent, and Phase 2 web steps can start while 1.9 soaks.

## 6. Risks that change the sequence

| Risk | Effect on plan | Response |
|---|---|---|
| Oddschecker blocks scraping | Step 1.6 slips; Strategy 1 needs bet365 prices | Decision gate at 1.5; proxy, scraping service or paid odds API behind the adapter |
| Phil's PC sleeps or restarts during collection | Gaps in data | Never-sleep setting, or bring Step 6.1 to 6.4 forward after 1.9 |
| Azure PostgreSQL 18 differs from the PG16 tests | Step 6.3 fails | Report the exact error; migrations use no 18-only features |
| `prisma generate` fails | Blocks everything at 0.2 | Stop and report; do not change versions |
| Matching accuracy is poor | Few usable events | Review screen plus AI suggestions; tune thresholds |
| Playwright on Azure worker image | Chromium dependencies | Image installs with `--with-deps`; test in 6.1 |

## 7. If time runs short: cut order (from PRD 15)

1. Drop chart polish and dark mode (Step 2.1 and 2.5 extras).
2. Drop S and C items: breakdowns, confidence ranges, result comparison, CSV export (Step 3.7, 4.4).
3. Ship Step 3.6 as the Strategy 1 template only; the general rule builder follows after 18 December.
4. Basic email alerts: hourly cap only (Step 4.5).
5. Phase 5 AI features: ship in order 5.1, 5.2, 5.4, 5.3; anything not done follows after the MVP date.

**Never cut:** Phase 1 collection, event matching, the data health screen, the stale-data flag, and the backtest sample-size warning.
