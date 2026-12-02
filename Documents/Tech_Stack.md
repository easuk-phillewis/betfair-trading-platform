# Betfair Trading Platform: Tech Stack (locked versions)

| | |
|---|---|
| **Document version** | 1.0 |
| **Date** | 2 December 2026 |
| **Owner** | Phil |
| **Purpose** | Input document for Claude Code. It fixes every dependency to an exact version so the build is reproducible |
| **Related** | `Betfair_Trading_Platform_PRD.md` (what to build). This document says what to build it with |
| **Versions checked on** | 2 December 2026, against the npm registry, GitHub and vendor documentation |

---

## 1. How Claude Code must use this document

1. **Use exactly the versions in this document.** Write them into `package.json` with no `^` or `~`. Commit `package-lock.json`.
2. **Do not add, swap or upgrade any dependency without asking Phil first.** This includes "helpful" extras that a scaffolding tool or `shadcn add` wants to install.
3. **Do not add any library that is less than 2 years old or has fewer than 10,000 GitHub stars.** The only exceptions are the four listed in section 4. Ask before adding any other.
4. If a version here fails to install or build, **stop and report it**. Do not silently change it.
5. Read the PRD first. Version 1 does **not** place real bets.

---

## 2. Version policy (decided with Phil)

| Rule | Detail |
|---|---|
| Exact pins | No version ranges. `.npmrc` sets `save-exact=true` and `engine-strict=true` |
| Latest stable | Each package is the latest **stable** release on 2 December 2026. Release candidates, betas and canary builds are never used |
| Maturity | Library must be at least 2 years old and have at least 10,000 GitHub stars, with the exceptions in section 4 |
| Young majors | Where the newest **major** version was released less than 90 days ago, the newest release of the **previous** major is used instead (applied to nodemailer, jsdom and jest-dom; the last two were then dropped, see section 5) |
| Compatibility | Where the latest stable version conflicts with another package's peer dependencies, the newest compatible version is used (applied to TypeScript and ESLint, see section 3) |
| Verification | The full set was installed together and checked with `npm ls` (no invalid or missing peers), `tsc --noEmit`, `eslint`, `vitest run` and `next build` on a skeleton app. **One step could not be verified**: `prisma generate` (see section 9) |

---

## 3. Decisions that differ from "just take the newest"

| Package | Newest stable | Pinned | Reason |
|---|---|---|---|
| TypeScript | 7.0.2 | **6.0.3** | `eslint-config-next` and `typescript-eslint` both require TypeScript below 6.1.0 |
| ESLint | 10.16.0 | **9.39.5** | `eslint-config-next` pulls in `eslint-plugin-react`, `eslint-plugin-import` and `eslint-plugin-jsx-a11y`, whose peer ranges stop at ESLint 9. ESLint 9.39.5 shows a "no longer supported" deprecation notice from npm. It is still the correct pin until `eslint-config-next` supports ESLint 10 |
| Prisma | 8.0.0-rc.36 (the `latest` tag points to a release candidate) | **7.10.1** | Latest **stable** release. Release candidates are excluded |
| nodemailer | 10.6.3 | **7.0.13** | Version 10.0.0 was released 4 September 2026 (under 90 days). Also `next-auth` declares `nodemailer@^7` as its optional peer |
| Node.js | 26.14.0 (LTS since 28 October 2026) | **26.14.0** | Originally pinned to 24.23.0. Changed to 26.14.0 by Phil on 2 December 2026 (the version installed on his machine). `@types/node` stays at 24.19.4 until Phil decides otherwise |
| Auth library | Better Auth 1.7.29 | **next-auth 4.24.15** | See section 6. Our use case (one user, stateless JWT session, no auth tables) is the case where the Auth.js team says to stay with Auth.js |

---

## 4. Documented exceptions to the "10,000 stars" rule

| Package | Stars | Why it is allowed |
|---|---|---|
| `@anthropic-ai/sdk` | 2.1k | Official Anthropic SDK for the Claude API. No alternative is acceptable |
| `class-variance-authority` | 6.9k | Required by shadcn/ui components. It is the standard, and no established alternative exists |
| `clsx` | 9.8k | Same: part of shadcn/ui's `cn()` helper. Library is from 2018 and used by almost everything |
| `tailwind-merge` | 5.7k | Same: part of shadcn/ui's `cn()` helper |

No exception is needed for age. Every pinned library first appeared on npm at least two years ago. (The youngest are `@tailwindcss/postcss`, February 2024, and the `shadcn` CLI, July 2024, which are tools from long-standing projects.)

---

## 5. Excluded libraries (do not add these back)

| Library | Why it was left out |
|---|---|
| `echarts-for-react` | About 5k stars. We use ECharts directly in a small wrapper component |
| `next-themes` | About 6k stars. Dark mode is done with a CSS class and a few lines of code |
| `@hookform/resolvers` | Under 10k stars. Use `react-hook-form` with a small custom resolver that calls `zod`'s `safeParse` |
| `tw-animate-css` | Under 2 years old (March 2025). Without it, shadcn components lose enter and exit animations only |
| `@testing-library/react`, `@testing-library/dom`, `@testing-library/jest-dom`, `jsdom` | `dom` and `jest-dom` are under 10k stars, and `jsdom` 31 and `jest-dom` 8 are majors under 90 days old. Unit tests cover logic only. Pages are tested end to end with Playwright |
| `pino-pretty` | Under 10k stars. Logs are JSON, read in Azure Log Analytics |
| `prettier-plugin-tailwindcss` | Under 10k stars. Class sorting is not needed |
| `dotenv` | Not needed. Node 26 has `--env-file`, and Next.js loads `.env` files itself |
| `node-cron`, `bullmq`, `pg-boss` | Under 10k stars or need extra infrastructure. The worker uses a simple tick loop |
| `@azure/*` SDK packages | Azure SDK monorepo has under 10k stars. Secrets arrive as environment variables through Container Apps Key Vault references, and email goes through SMTP |
| Any Betfair client library for Node | None is established. A thin client is written on built-in `fetch` and `node:https` |
| `@vitejs/plugin-react`, `@testing-library/*` | Not needed without component tests |
| `date-fns-tz` | Not needed. Display uses `Intl.DateTimeFormat` with `Europe/London` |
| `lightweight-charts`, `recharts` | ECharts was chosen |
| `@next-auth/prisma-adapter` | Sessions are stateless JWT, so there is no auth table |

---

## 6. Authentication choice

- **Library:** `next-auth` 4.24.15 with the **Azure AD (Microsoft Entra ID)** provider, using Phil's Microsoft work account.
- **Session:** JWT (stateless). No database adapter, no auth tables.
- **Access control:** only the single email address in `ALLOWED_EMAIL` and the single tenant in `AZURE_AD_TENANT_ID` may sign in. Everyone else is rejected in the `signIn` callback.
- **Why not Better Auth?** The Auth.js project has joined Better Auth, and its README recommends Better Auth for new projects unless stateless sessions without a database are needed. Stateless sessions are exactly what this app uses. Next-auth 4.24.15 passed the build check with Next.js 16.5.0.
- **Known risk:** `next-auth` v4 is in a slow-maintenance state (last release July 2026). A move to Better Auth is a possible later task, but not a v1 task.
- **MFA:** enforce it in the Microsoft Entra tenant (Conditional Access), not in code.

---

## 7. Architecture and hosting

```
 Browser (Phil)
     |
 [Azure Container Apps]  web  : Next.js 16 App Router (dashboard, API routes, auth)
 [Azure Container Apps]  worker: TypeScript process (collectors, matching, strategy engine,
                                 backtests, paper trades, email alerts)  <- always on, 1 replica
     |                          |
     |                          +--> Oddschecker (Playwright)   +--> Betfair API (fetch / node:https)
     |                          +--> Anthropic Claude API       +--> SMTP (Azure Communication Services)
 [Azure Database for PostgreSQL Flexible Server, PostgreSQL 18]
```

| Item | Decision |
|---|---|
| Code layout | **One repository, one `package.json`.** `src/` is the Next.js app. `worker/` holds the worker entry points. `src/lib/` and `prisma/` are shared by both |
| Worker language | TypeScript (same as the web app), run with `tsx` |
| Worker scheduling | A single process with a one-minute tick loop that decides which events are due (30 minutes normally, 5 minutes in the final hour, per the PRD). No scheduling library |
| Scraping | **Playwright** (`playwright` 1.65.2) with headless Chromium inside the worker image. Proxy settings come from environment variables |
| Betfair | Thin custom client on built-in `fetch`. Certificate login uses `node:https` with the client certificate and key |
| Database | **Azure Database for PostgreSQL Flexible Server, major version 18** (18.6 is the current minor, managed by Azure) |
| Time-series storage | No TimescaleDB. Price snapshot tables use **PostgreSQL native partitioning by month**, created by raw SQL in migrations (Prisma cannot define partitions) |
| ORM | **Prisma 7.10.1** with the `pg` driver adapter |
| Region | UK South (suggested) |
| Budget | None set. Choose small starting sizes and review cost after the first week |

### Azure resources (all defined in Bicep)

| Resource | Notes |
|---|---|
| Resource group | One for the whole app |
| Azure Container Registry | Holds the `web` and `worker` images. Build with `az acr build` so CI needs no Docker daemon actions |
| Container Apps environment + two apps | `web` with external HTTPS ingress, 1 replica minimum. `worker` with no ingress, **1 replica minimum, always on** (not a scheduled job: it must survive restarts and keep state between ticks) |
| PostgreSQL Flexible Server | Private access or firewall limited to the Container Apps environment. Automated backups on |
| Key Vault | Holds all secrets. Container Apps reads them through **Key Vault references**, so the app code needs no Azure SDK |
| Log Analytics workspace | Receives container logs. Application Insights SDK is **not** used |
| Azure Communication Services (Email) | SMTP relay for alerts, used through `nodemailer` |
| Managed identity | For the apps to read Key Vault and pull from the registry |

---

## 8. Locked versions

### 8.1 Runtime and tooling

| Item | Exact version | Notes |
|---|---|---|
| Node.js | **26.14.0** | Pin in `package.json` `engines`, `.nvmrc`, and Docker images. Phil's Windows machine must have this version installed |
| npm | The version bundled with Node 26.14.0 | Package manager is **npm**. (The sandbox used npm 10.9.9 on Node 22.23.5. Phil's machine has npm 12.2.0.) |
| PostgreSQL (Azure) | **18** (18.6 current) | |
| Bicep CLI | **0.48.1** | |
| Docker base image (web and worker) | `node:26.14.0-bookworm-slim` | Tag follows Docker Hub's naming. **Verify the tag exists when first building.** The sandbox could not reach Docker Hub |
| Azure CLI | Preinstalled on `ubuntu-latest` runners | Used with `az acr build` and `az containerapp update` |

### 8.2 GitHub Actions (CI/CD on GitHub)

| Action | Exact version |
|---|---|
| `actions/checkout` | v7.0.1 |
| `actions/setup-node` | v7.1.0 |
| `Azure/login` | v3.1.0 |

The release years were not shown on the GitHub pages. They are the latest releases listed on 2 December 2026. Confirm the tags exist when the workflow is first written. Consider pinning each to a full commit SHA.

### 8.3 Application dependencies (`dependencies`)

| Package | Exact version | Role | Released | Stars | Note |
|---|---|---|---|---|---|
| `next` | **16.5.0** | Framework, App Router | 2026-12-02 | 143.1k | See "freshness" note below |
| `react` | **19.3.1** | UI | 2026-10-14 | 252.4k | |
| `react-dom` | **19.3.1** | UI | 2026-10-14 | 252.4k | |
| `@prisma/client` | **7.10.1** | Database client | 2026-10-15 | 47.7k | Prisma repo |
| `@prisma/adapter-pg` | **7.10.1** | Prisma driver adapter for PostgreSQL | 2026-10-15 | 47.7k | Required by Prisma 7 |
| `pg` | **8.23.1** | PostgreSQL driver | 2026-09-30 | 13.2k | |
| `next-auth` | **4.24.15** | Authentication (Entra ID) | 2026-07-20 | 28.4k | See section 6 |
| `@anthropic-ai/sdk` | **1.16.0** | Claude API | 2026-12-01 | 2.1k | Exception (section 4) |
| `@tanstack/react-query` | **5.108.4** | Client data fetching | 2026-11-23 | 50.5k | |
| `@tanstack/react-table` | **9.3.1** | Tables (blotter, opportunities) | 2026-10-12 | 28.4k | v9.0.0 released 2026-08-04 (120 days ago) |
| `zod` | **4.6.7** | Validation (forms, env, API input, strategy rules) | 2026-10-12 | 44.0k | |
| `react-hook-form` | **7.92.0** | Forms (strategy builder, settings) | 2026-11-11 | 44.9k | |
| `echarts` | **6.1.0** | Charts (price history) | 2026-05-19 | 67.7k | Used directly, no wrapper library |
| `radix-ui` | **1.8.1** | Accessible UI primitives used by shadcn | 2026-10-12 | 19.5k | |
| `class-variance-authority` | **0.7.1** | Component variants | 2024-11-26 | 6.9k | Exception |
| `clsx` | **2.1.1** | Class names | 2024-04-23 | 9.8k | Exception |
| `tailwind-merge` | **3.7.3** | Merge Tailwind classes | 2026-12-01 | 5.7k | Exception |
| `lucide-react` | **1.86.0** | Icons | 2026-12-02 | 25.9k | |
| `nodemailer` | **7.0.13** | Email alerts through SMTP | 2026-01-27 | 17.7k | Previous major (see section 3) |
| `pino` | **10.4.0** | JSON logging | 2026-10-02 | 18.3k | |
| `date-fns` | **4.4.0** | Date arithmetic (UTC) | 2026-05-29 | 36.6k | |
| `playwright` | **1.65.2** | Headless browser for scraping (worker) | 2026-12-01 | 100.6k | |

### 8.4 Development dependencies (`devDependencies`)

| Package | Exact version | Role | Released | Stars |
|---|---|---|---|---|
| `typescript` | **6.0.3** | Language (see section 3) | 2026-04-16 | 111.9k |
| `@types/node` | **24.19.4** | Node 24 types | 2026-11-25 | DefinitelyTyped |
| `@types/react` | **19.3.3** | Types | 2026-11-25 | DefinitelyTyped |
| `@types/react-dom` | **19.3.0** | Types | 2026-09-09 | DefinitelyTyped |
| `@types/pg` | **8.23.1** | Types | 2026-08-17 | DefinitelyTyped |
| `@types/nodemailer` | **7.0.12** | Types (matches nodemailer 7) | 2026-06-10 | DefinitelyTyped |
| `prisma` | **7.10.1** | Schema, migrations, client generation | 2026-10-15 | 47.7k |
| `tailwindcss` | **4.3.5** | Styling | 2026-11-06 | 98.9k |
| `@tailwindcss/postcss` | **4.3.5** | Tailwind through PostCSS (Next.js) | 2026-11-06 | 98.9k |
| `shadcn` | **4.23.1** | CLI that copies UI components into the repo | 2026-11-25 | 128k |
| `eslint` | **9.39.5** | Linting (see section 3) | 2026-07-10 | 27.5k |
| `eslint-config-next` | **16.5.0** | Next.js lint rules | 2026-12-02 | Next.js repo |
| `prettier` | **3.10.1** | Formatting | 2026-11-12 | 52.3k |
| `vitest` | **5.1.2** | Unit tests (strategy engine, matching, backtests) | 2026-11-25 | 17.1k |
| `@vitest/coverage-v8` | **5.1.2** | Test coverage | 2026-11-25 | 17.1k |
| `vite` | **8.4.1** | Required by Vitest. Pinned so it cannot drift | 2026-12-02 | Vite repo |
| `@playwright/test` | **1.65.2** | End-to-end tests (same version as `playwright`) | 2026-12-01 | 100.6k |
| `tsx` | **4.23.15** | Runs the TypeScript worker | 2026-09-20 | 12.2k |

### 8.5 Freshness note
Next.js 16.5.0, `eslint-config-next` 16.5.0, `vite` 8.4.1 and `lucide-react` 1.86.0 were published on **2 December 2026**, and `playwright`, `tailwind-merge` and the Anthropic SDK on **1 December**. They were chosen because you asked for the latest version, and the skeleton build passed with them. If a problem appears, the fallback for Next.js is **16.4.6** (released 9 November 2026) with `eslint-config-next` 16.4.6. That fallback was not build-tested.

### 8.6 The exact `package.json` that was verified

```json
{
  "name": "betfair-trading-platform",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": { "node": "26.14.0" },
  "scripts": {
    "dev": "next dev",
    "build": "next build",
    "start": "next start",
    "lint": "eslint .",
    "format": "prettier --check .",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "test:e2e": "playwright test",
    "db:generate": "prisma generate",
    "db:deploy": "prisma migrate deploy",
    "worker": "tsx --env-file=.env worker/index.ts"
  },
  "dependencies": {
    "@anthropic-ai/sdk": "1.16.0",
    "@prisma/adapter-pg": "7.10.1",
    "@prisma/client": "7.10.1",
    "@tanstack/react-query": "5.108.4",
    "@tanstack/react-table": "9.3.1",
    "class-variance-authority": "0.7.1",
    "clsx": "2.1.1",
    "date-fns": "4.4.0",
    "echarts": "6.1.0",
    "lucide-react": "1.86.0",
    "next": "16.5.0",
    "next-auth": "4.24.15",
    "nodemailer": "7.0.13",
    "pg": "8.23.1",
    "pino": "10.4.0",
    "playwright": "1.65.2",
    "radix-ui": "1.8.1",
    "react": "19.3.1",
    "react-dom": "19.3.1",
    "react-hook-form": "7.92.0",
    "tailwind-merge": "3.7.3",
    "zod": "4.6.7"
  },
  "devDependencies": {
    "@playwright/test": "1.65.2",
    "@tailwindcss/postcss": "4.3.5",
    "@types/node": "24.19.4",
    "@types/nodemailer": "7.0.12",
    "@types/pg": "8.23.1",
    "@types/react": "19.3.3",
    "@types/react-dom": "19.3.0",
    "@vitest/coverage-v8": "5.1.2",
    "eslint": "9.39.5",
    "eslint-config-next": "16.5.0",
    "prettier": "3.10.1",
    "prisma": "7.10.1",
    "shadcn": "4.23.1",
    "tailwindcss": "4.3.5",
    "tsx": "4.23.15",
    "typescript": "6.0.3",
    "vite": "8.4.1",
    "vitest": "5.1.2"
  }
}
```

`.npmrc`:
```
save-exact=true
engine-strict=true
```

The skeleton that was tested had `"type": "module"` and the `scripts` above were added afterwards. Everything else in the block is exactly what was installed.

---

## 9. Claude API

| Item | Decision |
|---|---|
| SDK | `@anthropic-ai/sdk` 1.16.0 (official) |
| Model for **matching** (cheaper) | `claude-haiku-5-5` |
| Model for **analysis** (stronger) | `claude-opus-5-5` |
| Configuration | Both model IDs are environment variables (`CLAUDE_MODEL_MATCHING`, `CLAUDE_MODEL_ANALYSIS`) so they can change without a code change |
| Alternative for analysis | `claude-sonnet-5-5` is cheaper than Opus and can be swapped in by changing the environment variable. Also available: `claude-fable-5-2` |
| Model IDs checked | Against the Anthropic models page on 2 December 2026 |

### The four AI features (v1)

| Feature | Model | Notes |
|---|---|---|
| **Event and selection name matching** | Haiku | Used for names that the rule-based matcher cannot match confidently. Returns a structured result with a confidence score. Results go to the matching review screen, **never straight into trading data** |
| **Explain a backtest result in plain English** | Opus | Input is the summary statistics and the sample size, not raw price data |
| **Build a strategy from a plain-English description** | Opus | Output must validate against the same `zod` schema the rule builder uses. The result is shown to the user to review and save. It is never saved automatically |
| **Daily summary** | Opus | Short text emailed or shown on the dashboard |

### Rules for all Claude API calls
- Validate every structured response with `zod`. If validation fails, retry once, then fail visibly.
- Never send credentials, API keys or personal data in a prompt.
- Log the model, token counts and cost estimate for each call, so spend is visible.
- The AI output explains and suggests. It never changes the backtest numbers or places a bet.

---

## 10. Configuration

### Environment variables

| Variable | Used by | Source in Azure |
|---|---|---|
| `DATABASE_URL` | Prisma CLI only (owner role: `prisma generate`, `migrate deploy`). Never the running apps | Key Vault (deploy pipeline) |
| `DATABASE_URL_WEB` | web (`app_web` role) | Key Vault |
| `DATABASE_URL_WORKER` | worker (`app_worker` role) | Key Vault |
| `DATABASE_URL_READONLY` | reporting and debugging (`app_readonly` role) | Key Vault |
| `NEXTAUTH_URL`, `NEXTAUTH_SECRET` | web | Key Vault / app setting |
| `AZURE_AD_CLIENT_ID`, `AZURE_AD_CLIENT_SECRET`, `AZURE_AD_TENANT_ID` | web | Key Vault |
| `ALLOWED_EMAIL` | web | App setting |
| `ANTHROPIC_API_KEY` | web, worker | Key Vault |
| `CLAUDE_MODEL_MATCHING` (`claude-haiku-5-5`), `CLAUDE_MODEL_ANALYSIS` (`claude-opus-5-5`) | web, worker | App setting |
| `BETFAIR_APP_KEY`, `BETFAIR_USERNAME`, `BETFAIR_PASSWORD` | worker | Key Vault |
| `BETFAIR_CERT_PEM`, `BETFAIR_KEY_PEM` | worker | Key Vault (certificate login) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `ALERT_EMAIL_TO` | worker | Key Vault / app setting |
| `SCRAPER_PROXY_URL` | worker | Key Vault |

All environment variables are validated at start-up with a `zod` schema. The app refuses to start if one is missing. **Exception (decided by Phil, 2 December 2026):** the worker needs only the database and Betfair variables to start. The SMTP variables and the Claude API variables are validated with `zod` when email alerts or AI jobs first use them, and the worker logs a warning at start-up if they are not set. Collection must never be blocked by alert or AI settings.

### Prisma 7 notes
- The database URL lives in `prisma.config.ts`, not in `schema.prisma`.
- The app builds its client with `new PrismaClient({ adapter: new PrismaPg({ connectionString }) })`.
- Partitioned tables, indexes for time-series queries and any extension setup go in hand-written SQL migrations.

### Next.js 16 notes for Claude Code
- App Router only. Dynamic request data (`params`, `searchParams`, `cookies()`, `headers()`) is **asynchronous**.
- `middleware.ts` was renamed `proxy.ts` in Next.js 16. If route protection is added at that level, check the Next.js 16 docs.
- `next.config.ts` sets `output: "standalone"` so the Docker image stays small.
- `next lint` no longer exists. Run `eslint .` directly (the `lint` script does this).

### Tailwind 4 and shadcn
- Tailwind 4 has no `tailwind.config.js` by default. Setup is `@import "tailwindcss";` in `globals.css` plus `@tailwindcss/postcss` in `postcss.config.mjs`.
- Initialise shadcn with `npx shadcn@4.23.1 init`. Add only components that need no new libraries. **If a component wants a library that is not in section 8, ask Phil first.**
- Dark mode uses a `dark` class on `<html>`.

---

## 11. What could not be verified

| Item | Status |
|---|---|
| `prisma generate` | **Not verified.** The sandbox could not download Prisma's engine binaries (network allowlist). It is Claude Code's first check after install on Phil's machine. A type error about `PrismaClient` before generation is expected |
| Docker Hub tags (`node:26.14.0-bookworm-slim`) | Not reachable from the sandbox. Confirm when first building |
| Playwright Docker image | Not used. The worker image installs Chromium itself with `npx playwright install --with-deps chromium` on the Node base image, so the Playwright version stays tied to `package.json` |
| GitHub Actions release years | The pages showed day and month only |
| Azure PostgreSQL 18 with Prisma 7 | Prisma 7.10.1 and `pg` 8.23.1 are current and support it in principle. Test on the first migration |
| Runtime behaviour on Node 26 | The sandbox ran Node 22.23.5. Builds and tests passed there. First run on Node 26.14.0 is Claude Code's check |

---

## 12. Build order for Claude Code (suggested)

1. Create the repository structure and `package.json`, `.npmrc`, `.nvmrc` (`26.14.0`). Run `npm install`, then `npm ls` and confirm no invalid or missing peers.
2. Run `npx prisma generate` and report the result.
3. Add `tsconfig.json`, `next.config.ts`, `postcss.config.mjs`, `eslint.config.mjs` and `vitest.config.ts`. Confirm `npm run typecheck`, `lint`, `test` and `build` pass.
4. Create the Prisma schema from the PRD data entities, then the first migration (including partitioned snapshot tables).
5. Build the worker: Betfair client, Oddschecker collector (Playwright), matching, tick loop.
6. Build the web app: auth, data health screen, events and price history.
7. Add the strategy engine, strategy builder, backtester, paper trading, alerts.
8. Add Dockerfiles and the Bicep files, then the GitHub Actions workflow.

---

## 13. Maintenance

- **No automatic dependency updates.** Do not enable Dependabot or Renovate auto-merge.
- Review versions **once a quarter**, as a separate task, re-running the full check in section 2.
- Update this document whenever any version changes.
