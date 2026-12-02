# Betfair Trading Platform: Backend Schema

Version 1.0 · 2 December 2026 · Owner: Phil · Inputs: `Betfair_Trading_Platform_PRD.md` (v0.5), `Tech_Stack.md`

This is the design for the database, authentication, authorisation and API. The code is in `prisma/` (SQL migrations are the source of truth; `schema.prisma` mirrors them).

## 1. Principles

- **Azure stack, not Supabase.** PostgreSQL 18 Flexible Server, Prisma 7, next-auth with Entra ID. "RLS" in the PRD means PostgreSQL row-level security, enforced by the database itself.
- **Single user, no roles.** One allowed person. RLS is still on for user-owned tables as defence in depth and so multi-user is possible later without a rewrite.
- **Price history is immutable.** Snapshots and prices cannot be updated or deleted (database trigger). Corrections go in `data_corrections`.
- **No hard deletes** on business tables. Strategies use a `deleted_at` flag.
- **Collect only from now.** No ingestion tool, no historical import (PRD decision).
- **v1 places no bets.** The v2 order tables exist but are unused; live betting is off and the kill switch is on by default.
- All times are `timestamptz` (UTC). Odds are `numeric(9,2)`, money `numeric(14,2)`.

## 2. Files delivered

| File | Purpose |
|---|---|
| `prisma/migrations/20261202000001_init` | Enums, tables, constraints, indexes |
| `.../000002_partitions` | `create_monthly_partitions()`, default partitions, first 3 months |
| `.../000003_functions_triggers` | Functions, triggers, default settings, first sign-in function |
| `.../000004_roles_rls_views` | Roles, grants, RLS policies, views |
| `.../000005_seed` | bet365 bookmaker, Premier League competition |
| `prisma/schema.prisma` | Prisma models mirroring the SQL |
| `prisma.config.ts` | Prisma 7 datasource (`DATABASE_URL`) |

## 3. Entity relationships

```mermaid
erDiagram
  users ||--o{ settings : has
  users ||--o{ strategies : owns
  strategies ||--o{ strategy_versions : versions
  strategy_versions ||--o{ backtest_runs : tested_by
  backtest_runs ||--o{ signals : produces
  signals ||--o{ simulated_trades : triggers
  strategies ||--o{ paper_bank_ledger : tracks
  competitions ||--o{ events : contains
  events ||--o{ markets : has
  markets ||--o{ selections : has
  markets ||--o{ market_snapshots : observed_as
  market_snapshots ||--o{ bookmaker_prices : holds
  market_snapshots ||--o{ exchange_prices : holds
  bookmakers ||--o{ bookmaker_prices : quotes
  selections ||--o{ bookmaker_prices : priced
  selections ||--o{ exchange_prices : priced
  participants ||--o{ participant_aliases : known_as
  collection_runs ||--o{ market_snapshots : creates
  collection_runs ||--o{ collection_errors : logs
  users ||--o{ jobs : requests
  users ||--o{ alert_events : receives
  users ||--o{ orders : "v2"
  orders ||--o{ order_fills : "v2"
```

## 4. Table catalogue

### Identity and configuration
- **users**: one row (Entra object id, tenant, email). Unique on `lower(email)`.
- **settings**: key/value JSON per user (PK `user_id, key`). 14 defaults seeded (collection intervals, final-hour window, commission 5%, default fill model, alert limits, paper stake and bank, timezone).
- **audit_log**: who changed what (strategies, settings, competitions, bookmakers, risk limits, trading controls). Records the real DB login in `db_role`. Immutable.

### Reference data
- **bookmakers**: `is_reference_sharp` marks bet365. `oddschecker_code` to be filled in by the worker.
- **competitions**: `is_enabled` is the whitelist. Premier League enabled; UK racecourses added by the worker, all UK meetings enabled.
- **participants / participant_aliases**: canonical teams and horses and the names each source uses (RULE, AI or MANUAL origin).
- **events**: a match or a race (`scheduled_start`, status, `collection_stopped_at`).
- **markets**: `MATCH_ODDS` (football win/draw/lose) or `WIN` (racing). `is_collecting` controls the schedule.
- **selections**: home/draw/away or a runner. Racing fields: `jockey_name`, `trainer_name`, `cloth_number`, `stall_draw`. `status` and `status_changed_at` record non-runners.
- **selection_status_history**: every status change with the time observed (deductions are not modelled).
- **selection_benchmarks**: BSP and final pre-start prices for later comparison.
- **match_candidates**: matching decisions: result, confidence and model only (no AI prompt or response stored).
- **data_corrections**: manual overrides, kept alongside the untouched raw data.

### Collection
- **collection_runs / collection_errors**: one run per source per cycle; errors typed (BLOCKED, TIMEOUT, LAYOUT_CHANGED and so on). Feeds the data-health page and alerts.

### Price history (partitioned monthly on `observed_at`)
- **market_snapshots**: one per market, source and cycle (`seconds_to_start`, market status, total matched).
- **bookmaker_prices**: per selection and bookmaker. `state` PRICED, SUSPENDED or NO_PRICE; PRICED requires price > 1.00. Parsed values only; no raw HTML stored.
- **exchange_prices**: best 3 back and lay prices and sizes, last traded price, selection matched. Composite FK to the snapshot.
- Main index: `bookmaker_prices (selection_id, bookmaker_id, observed_at DESC)`.
- Partitions are named `<table>_pYYYYMM`. A DEFAULT partition catches anything outside the created range.

### Jobs
- **jobs**: queue for backtests, scrape-now, rematching and AI tasks. Claimed with `FOR UPDATE SKIP LOCKED` via `claim_next_job()`. The web app inserts; the worker runs.

### Strategies and results
- **strategies**: name, status (DRAFT, ACTIVE, PAUSED), alerts and paper flags, stake mode (FIXED or PERCENT_OF_BANK), `current_version_id`, `deleted_at`.
- **strategy_versions**: immutable JSON rule definition plus hash. Edits create a new version, so every backtest is reproducible.
- **backtest_runs**: parameters, snapshot of settings, metrics (hit rate, ROI, P&L, confidence intervals, sample warning), breakdown JSON, AI explanation. One row per fill model, grouped by `run_group_id` (`UNIQUE(run_group_id, fill_model)`).
- **signals**: each detection, with composite FKs to the exact snapshots used and the trigger values. Source BACKTEST or LIVE.
- **simulated_trades**: back at the Betfair price, lay target at the bet365 price. Status OPEN, HEDGED, UNHEDGED, SETTLED, VOID. `hit` means the lay matched before the start; unmatched becomes UNHEDGED (policy `UNHEDGED_RESULT`). Mode BACKTEST or PAPER.
- **paper_bank_ledger**: append-only bank movements per strategy; balance is the last row.

### Alerts and AI
- **alert_events**: email alerts and their delivery status, with rate-limit suppression.
- **ai_usage_log**: model, tokens, estimated cost per call. **daily_summaries**: one AI summary per day.

### Version 2 (unused in v1)
- **trading_controls** (live betting off, kill switch on), **risk_limits**, **orders** (unique `idempotency_key`), **order_fills**, **order_events**.

## 5. Authentication flow

1. User opens the app; `proxy.ts` redirects unauthenticated requests to `/api/auth/signin`.
2. next-auth (v4) signs in with the **Azure AD (Entra ID)** provider, JWT sessions, no database adapter.
3. `signIn` callback rejects anyone whose tenant is not `AZURE_AD_TENANT_ID` or whose email is not `ALLOWED_EMAIL`.
4. On success the callback calls the SECURITY DEFINER function `upsert_user_on_signin(entra_oid, tenant, email, name)`. It creates the single user on first sign-in, refuses a second distinct user, updates `last_sign_in_at`, and seeds settings, `trading_controls` and `risk_limits`.
5. The returned user id is stored in the JWT. Route handlers call `requireUser()`, which reads the session and returns `{ userId }` or throws 401.
6. The worker has no user session; it authenticates to the database with its own role.

## 6. Authorisation

**Three database roles** (LOGIN, NOINHERIT; passwords set out-of-band, never in migrations):

| Role | Used by | Rights |
|---|---|---|
| `app_web` | Next.js | Read all; narrow writes (settings, strategies, versions, jobs insert, match decisions, alerts read). No DELETE anywhere. |
| `app_worker` | Worker | Insert market data and results, update jobs, runs and trades. No DELETE. |
| `app_readonly` | Reporting or debugging | SELECT only, still RLS-scoped. |

The table owner (used only for migrations) bypasses RLS.

**RLS** is enabled on user-owned tables: settings, strategies, strategy_versions, backtest_runs, signals, simulated_trades, paper_bank_ledger, alert_events, daily_summaries, trading_controls, risk_limits, orders. Special cases: users (own row), jobs (`requested_by`), audit_log and ai_usage_log (select own), order_fills and order_events (via the parent order).
- Web and readonly policies: `user_id = app_current_user_id()`.
- Worker policies: `USING (true)`, since it acts for the system.
- Market and reference data has no RLS.

**Setting the user per request.** Every web database call runs in a transaction that first executes `SELECT set_config('app.user_id', $1, true)`. Implement as a Prisma `$extends` wrapper (`withUser(userId, fn)`); without it, RLS returns no rows.

## 7. Functions and triggers

| Function | Purpose |
|---|---|
| `app_current_user_id()` | Reads `app.user_id` for RLS |
| `set_updated_at()` | Trigger on 16 tables |
| `prevent_mutation()` | Blocks UPDATE/DELETE: market_snapshots, bookmaker_prices, exchange_prices, selection_status_history, strategy_versions, signals, paper_bank_ledger, audit_log, ai_usage_log, data_corrections, order_fills, order_events |
| `prevent_hard_delete()` | Blocks DELETE on users, competitions, participants, events, markets, selections, strategies, backtest_runs, simulated_trades, orders, alert_events, daily_summaries, match_candidates |
| `audit_row_change()` | Writes `audit_log` for strategies, settings, competitions, bookmakers, risk_limits, trading_controls |
| `record_selection_status()` | Appends to `selection_status_history` when a selection's status changes |
| `claim_next_job(worker, types)` | Atomically claims one job |
| `release_stale_jobs(timeout)` | Re-queues jobs whose worker died (default 10 min) |
| `create_monthly_partitions(months_ahead, from)` | Creates next months' partitions for the three price tables |
| `seed_default_settings(user)` | Inserts the 14 default settings |
| `upsert_user_on_signin(...)` | First sign-in with single-user guard |

**Views** (`security_invoker`): `v_latest_exchange_price`, `v_latest_bookmaker_price`, `v_strategy_performance`, `v_data_health`.

## 8. API endpoints (`/api/v1`)

Conventions: JSON; Zod validation on every input; errors as `application/problem+json`; cursor pagination (`?cursor=&limit=`); all routes require a session except `/api/health`. Long operations return `202` with a job id.

| Area | Endpoints |
|---|---|
| Health | `GET /api/health` (no auth; DB ping) |
| Settings | `GET /settings`, `PATCH /settings/{key}` |
| Competitions | `GET /competitions`, `PATCH /competitions/{id}` (enable/disable) |
| Events and markets | `GET /events?from=&to=&sport=&competition=`, `GET /events/{id}`, `GET /markets/{id}`, `GET /markets/{id}/prices?from=&to=` (price history for charts) |
| Opportunities | `GET /opportunities` (current signals per active strategy) |
| Matching | `GET /matching/candidates?status=`, `POST /matching/candidates/{id}/decision`, `POST /matching/rematch` (job), `POST /matching/ai-suggest` (job) |
| Strategies | `GET/POST /strategies`, `GET/PATCH/DELETE /strategies/{id}` (DELETE sets `deleted_at`), `POST /strategies/{id}/versions`, `GET /strategies/{id}/versions`, `POST /strategies/ai-draft` (job) |
| Backtests | `POST /backtests` (queues job, runs all three fill models), `GET /backtests`, `GET /backtests/{id}` (metrics, breakdown), `GET /backtests/{id}/trades`, `POST /backtests/{id}/explain` (job) |
| Trades and P&L | `GET /trades?mode=paper`, `GET /pnl?strategyId=&from=&to=` |
| Paper bank | `GET /strategies/{id}/bank`, `POST /strategies/{id}/bank/adjustments` |
| Alerts | `GET /alerts`, `POST /alerts/test` |
| Data health | `GET /health/collection` (runs, errors, staleness, gaps) |
| Jobs | `GET /jobs/{id}`, `POST /jobs/{id}/cancel`, `POST /collection/run-now` (job) |
| Summaries | `GET /summaries`, `GET /summaries/{date}` |
| Audit | `GET /audit` |
| v2 | `POST /orders`, `GET /orders`, `PUT /trading-controls` all return `501 Not Implemented` in v1 |

## 9. Key queries and indexes

- **Strategy 1 detection** (tested): latest Oddschecker snapshot per market, nearest earlier Betfair snapshot, bet365 price below every other PRICED bookmaker, and `(betfair_back1 - bet365) / bet365 >= 0.25`. The query ran correctly on synthetic data (one match, gap 0.30).
- Price lookups use `(selection_id, bookmaker_id, observed_at DESC)`; snapshot joins use `(snapshot_id, observed_at)` so partition pruning applies.
- Volume estimate: roughly 250 selections per cycle, 30-minute then 5-minute cadence, so low millions of rows per month; monthly partitions are ample.

## 10. Operations and caveats

1. **Apply migrations with `prisma migrate deploy` only.** Do not use `prisma migrate dev` or `db push` after the baseline; Prisma cannot model partitions and would try to alter them. Write new migrations by hand.
2. **Set role passwords out-of-band** (Key Vault) for `app_web`, `app_worker`, `app_readonly`, and build their connection strings from those.
3. **Worker must call `SELECT create_monthly_partitions(3)` daily.** The default partition catches anything missed, but data landing there needs moving later.
4. **BigInt in JSON:** `market_snapshots.id` and `signals.id` are BigInt; serialise as strings in API responses.
5. **Keep `schema.prisma` in step with the SQL.** A column-by-column check of all 34 models and 36 enums against the real database found no drift.
6. Prisma `@@unique` for partial or expression indexes (for example unique `lower(email)`, unique strategy name where not deleted) lives only in SQL.

## 11. Verification status

| Check | Result |
|---|---|
| All 5 migrations apply cleanly (PostgreSQL 16.15, non-superuser owner) | Passed |
| Single-user guard, RLS isolation, immutable and no-delete triggers | Passed |
| Role grants tested with real logins (web, worker, readonly) | Passed |
| Partition routing, composite FKs, check constraints | Passed |
| Job queue claim, stale release, RLS on jobs | Passed |
| `schema.prisma` syntax and relations (Prisma 7 schema validator) | Passed |
| `schema.prisma` vs database columns and enums | No drift |
| `prisma generate` and `migrate deploy` | **Not run** (Prisma engine download blocked in the build sandbox). First thing for Claude Code to run. |
| PostgreSQL 18 specifically | **Not run** (tested on 16; no 18-only features used) |
