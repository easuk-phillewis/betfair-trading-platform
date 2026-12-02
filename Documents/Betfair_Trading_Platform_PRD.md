# Betfair Trading Platform: Product Requirements Document

| | |
|---|---|
| **Version** | 0.5 (draft for review) |
| **Date** | 2 December 2026 |
| **Owner** | Phil |
| **MVP target date** | **18 December 2026** |
| **Status** | Draft. No open questions remain. Assumptions to confirm are in section 14.2 |
| **Code location** | `C:\Phil\Claude Code\Betfair Trading` |
| **Documents location** | `C:\Phil\Claude Code\Betfair Trading\Documents` |

---

## 1. Summary

The Betfair Trading Platform collects bookmaker odds from Oddschecker and exchange prices from the Betfair Exchange API, and stores them as its own time-series price history. A web dashboard shows that data, lets the user define trading strategies through a rule builder, and tests those strategies against the collected history to measure hit rate and ROI.

The main goal is to **reliably test trading strategies and find one that is profitable.**

Version 1 (v1) does **not** place real bets. Placing bets through the Betfair API is planned for version 2 (v2), once a strategy has proven itself.

This is a brand-new project and does not build on any earlier prototypes or tools.

## 2. Problem and opportunity

Betting and trading ideas are usually tested by hand: someone looks at prices, spots a pattern and remembers (or forgets) what happened next. Hand testing is slow and biased, and it doesn't produce enough observations to separate skill from luck. Historical exchange data exists, but historical bookmaker comparison data generally doesn't, so strategies that compare bookmakers with the exchange can't be backtested on purchased data.

The platform solves this by recording both sides continuously from day one, so any strategy defined later can be tested against a consistent, timestamped record of exactly what the market looked like.

## 3. Goals and non-goals

### 3.1 Goals (v1)
1. Collect bookmaker odds (Oddschecker) and exchange prices (Betfair API) automatically and reliably, every 30 minutes by default, and every 5 minutes in the final hour before the start (both configurable).
2. Store all collected prices as a permanent, queryable history.
3. Let the user define strategies through a UI rule builder, with no code.
4. Backtest strategies on collected data and report **hit rate** and **ROI**, with a clear indication of how many observations they rest on.
5. Present live opportunities, price history, strategy results, and a simulated P&L in a web dashboard.
6. Email the user when a strategy's rules qualify.
7. Run unattended, 24/7, on Azure.

### 3.2 Non-goals (v1)
- Placing real bets or orders (v2).
- Ingesting historic Betfair data files. Backtests use only data this platform collects.
- In-play (live match) trading. Pre-match only.
- Multi-user accounts, sharing or selling the platform.
- Mobile or tablet layouts. Desktop only.
- Sports and markets beyond those in section 6.
- Other exchanges (Smarkets, Matchbook) and bookmaker APIs.

## 4. Users

**Primary and only user (v1): Phil**, a single operator who wants to test and refine strategies, monitor opportunities, and later trade. The platform is built for personal use, so there is no multi-tenancy, billing or onboarding.

## 5. Guiding principles

1. **Data first.** The value of the platform grows with every day of clean data it records. Collection must be reliable above all else.
2. **Honest testing.** Backtests must not flatter the strategy. Fill assumptions are conservative and visible, and sample sizes are always shown.
3. **Configurable, not hard-coded.** Frequencies, thresholds, commission and strategy rules are settings, not code.
4. **Replaceable data sources.** Oddschecker scraping is the first source for bookmaker prices, but sources sit behind an adapter interface so a paid odds API can replace it if needed.
5. **Safe by default.** No real-money action in v1. When betting arrives in v2, it comes with risk controls and a paper-trading gate.

## 6. Scope

### 6.1 Sports and markets (v1)

| Sport | Markets | Notes |
|---|---|---|
| Football | Match Odds (home / draw / away) | Win-lose-draw only. Other football markets, such as Anytime Goalscorer, are not in v1 |
| Horse racing | Win | **Win only.** Place markets are out of scope for v1 |

Both sports are **pre-match only**. Collection stops at the off or kick-off.

### 6.2 Release phasing

| Phase | Content |
|---|---|
| **v1** | Data collection, storage, dashboard, strategy builder, backtesting, simulated (paper) tracking, email alerts |
| **v2** | Live bet placement through the Betfair API: back and lay orders, including leaving unmatched orders, with risk controls and a paper-trading gate |
| **Later** | Additional strategies, markets, sports, data sources and exchanges |

## 7. Core concepts

- **Event:** a football match or a horse race.
- **Market:** a bettable question about an event (for example Match Odds).
- **Selection:** one outcome in a market (a team, the draw, a horse).
- **Snapshot:** all prices for a market captured at one moment.
- **Signal:** a point in time when a strategy's rules are satisfied for a selection.
- **Simulated trade:** a trade the platform records as if it had been placed, so a strategy can be measured without real money.
- **Hit:** a simulated trade that achieved its objective (strategy-specific; defined for Strategy 1 in section 9).

## 8. Functional requirements

Priority key: **M** = must have for v1, **S** = should have, **C** = could have.

### 8.1 Data collection

#### 8.1.1 Oddschecker collection

| ID | Requirement | Priority |
|---|---|---|
| DC-01 | Collect bookmaker odds for every selection in every in-scope market, for every bookmaker Oddschecker shows. **bet365 must always be captured** | M |
| DC-02 | Store decimal odds with the collection timestamp (UTC), bookmaker, selection and market | M |
| DC-03 | Default collection interval is **30 minutes** until the final hour before the start, configurable globally in settings (down to 1 minute) | M |
| DC-04 | In the **final hour before the start** (kick-off or the off), collect every **5 minutes** by default. Both the final-hour window and its interval are configurable, and the feature can be switched off | M |
| DC-05 | Retry failed scrapes with back-off and record each failure with a reason (blocked, timeout, page changed, no data) | M |
| DC-06 | Support routing scrapes through paid proxies or a paid scraping service. Proxy and service settings are configuration only | M |
| DC-07 | Detect layout changes (a page returns no prices when it normally does) and raise an alert instead of silently storing empty data | M |
| DC-08 | Keep the odds source behind an adapter interface so that a paid odds API can replace or supplement Oddschecker without changing downstream code | M |
| DC-09 | Record "no price" or "suspended" states as distinct from a price of zero | M |

#### 8.1.2 Betfair Exchange collection

| ID | Requirement | Priority |
|---|---|---|
| DC-20 | Authenticate to the Betfair Exchange API with the user's app key (**the key type, delayed or live, must be confirmed**) | M |
| DC-21 | For each in-scope market, collect on each cycle: best available back prices, best available lay prices (with sizes), last traded price, and total matched volume | M |
| DC-22 | Exchange prices and liquidity are **always taken from the Betfair API**, never from Oddschecker | M |
| DC-23 | Collect on the same schedule as Oddschecker, with timestamps close enough that the two can be compared | M |
| DC-24 | Respect Betfair API rate limits and data-request weight limits, and handle session expiry by re-authenticating automatically | M |
| DC-25 | Record market status changes (open, suspended, closed) and the final result (winner and losers) so simulated trades can be settled | M |
| DC-26 | Betfair Exchange Stream collection for finer-grained data | C |

#### 8.1.3 Fixture discovery and event matching

| ID | Requirement | Priority |
|---|---|---|
| FD-01 | Collect only for competitions the user has enabled, using a **competition whitelist** edited in the dashboard. The initial whitelist is **the Premier League** for football and **all UK racing meetings** (every UK racecourse) for horse racing | M |
| FD-02 | Discover upcoming events for whitelisted competitions automatically each day | M |
| FD-03 | Automatically match Oddschecker events and selections to Betfair markets and runners (team, horse and course names differ between sources) | M |
| FD-04 | Provide a **mismatch screen** listing events or selections that could not be matched with confidence, where the user can confirm or correct a match manually | M |
| FD-05 | Save manual corrections as reusable aliases so the same mismatch doesn't recur | M |
| FD-06 | Do not use unmatched events in strategies or backtests | M |
| FD-07 | Stop collecting for an event at kick-off or race off, and keep the history | M |

### 8.2 Data storage

| ID | Requirement | Priority |
|---|---|---|
| DS-01 | Store everything in a relational database hosted on Azure, with time-series-friendly storage for price snapshots (the architecture section proposes the choice) | M |
| DS-02 | **Retain all collected data indefinitely.** No automatic deletion in v1 | M |
| DS-03 | Store all timestamps in UTC. Display UK time in the dashboard | M |
| DS-04 | Raw collected values are **immutable**. Corrections are stored as separate records, never as edits | M |
| DS-05 | Automated database backups with a tested restore process | M |
| DS-06 | Keep an audit trail of settings changes and strategy changes (who, when, old and new value) | S |

### 8.3 Strategy builder

The user defines strategies in the UI, with no code.

| ID | Requirement | Priority |
|---|---|---|
| SB-01 | Create, edit, duplicate, version, archive and delete strategies | M |
| SB-02 | A strategy consists of: scope (sport, market, competitions), one or more **conditions** combined with AND / OR, a **trade definition** (what the simulated trade does) and an **exit rule** | M |
| SB-03 | Conditions can compare: a selection's price at a given bookmaker, the best or lowest or highest price across bookmakers, the Betfair back, lay or last traded price, the percentage difference between any two, price change over a time window, time to kick-off, matched volume, and liquidity at a price | M |
| SB-04 | Support "bookmaker X is the **sole** lowest price", meaning every other bookmaker is higher | M |
| SB-05 | Every numeric threshold in a rule is a editable parameter | M |
| SB-06 | Changing a strategy creates a new version. Results are tied to the version that produced them, so earlier results stay valid | M |
| SB-07 | Validate rules before saving (no empty conditions, no impossible ranges) | M |
| SB-08 | A library of ready-made templates, beginning with Strategy 1 | S |

### 8.4 Backtesting and results

| ID | Requirement | Priority |
|---|---|---|
| BT-01 | Run a strategy against **all collected data** (or a chosen date range) and list every signal it generated | M |
| BT-02 | Report **hit rate** and **ROI** for every run | M |
| BT-03 | Report the **number of signals and simulated trades**, and warn clearly when the sample is too small to be meaningful | M |
| BT-04 | Show a confidence range for hit rate and ROI so the user can see how uncertain a result is | S |
| BT-05 | Break results down by competition, sport, market, odds range and time-to-kick-off bucket | S |
| BT-06 | Show an equity curve (cumulative simulated P&L) | S |
| BT-07 | Let the user drill from any result into the exact price snapshots that produced a signal, for checking | M |
| BT-08 | Use **only data collected by the platform.** No data is imported from files or external history | M |
| BT-09 | Make backtests reproducible: the same strategy version, data range and settings always give the same result | M |
| BT-10 | Commission is a setting (default **5%**) applied in all P&L and ROI figures. Results can be shown before and after commission | M |
| BT-11 | Fill assumptions are explicit settings (see 9.3) and are recorded with every run | M |
| BT-12 | Save and compare run results side by side | S |
| BT-13 | Export results to CSV | S |
| BT-14 | Walk-forward or out-of-sample testing (test on data not used to design the rules) | C |

### 8.5 Live monitoring, paper trading and alerts

| ID | Requirement | Priority |
|---|---|---|
| LM-01 | Evaluate active strategies against each new snapshot and flag current opportunities | M |
| LM-02 | Show live opportunities with the strategy name, event, selection, prices involved, time to kick-off and age of the data | M |
| LM-03 | **Paper trading:** when a signal fires on an active strategy, record a simulated trade automatically and settle it when the market closes. Paper trades are the forward test of a strategy and share the same fill model and commission setting as backtests | M |
| LM-04 | Send an **email alert** when a strategy qualifies, containing the event, selection, prices and a link to the dashboard | M |
| LM-05 | Per-strategy alert toggle, and a limit on how many emails can be sent per hour so the inbox is not flooded | M |
| LM-06 | Alert by email when collection breaks (scraper blocked, Betfair login failing, no data for N minutes) | M |
| LM-07 | An "unsafe to trust" flag on any opportunity built from stale data (age above a configurable limit) | M |
| LM-08 | Additional alert channels (Telegram, push) | C |

### 8.6 Dashboard

The dashboard is a **desktop web application**.

| Screen | Purpose | Priority |
|---|---|---|
| **Live opportunities** | Current signals from active strategies, sortable and filterable | M |
| **Events and price history** | Browse events. Chart bookmaker prices, including bet365, against the Betfair back, lay and last traded price over time, with zoom and pan | M |
| **Strategy builder** | Create and edit strategies through the rule builder (section 8.3) | M |
| **Backtest results** | Run strategies, view hit rate, ROI, sample size, breakdowns and signal lists (section 8.4) | M |
| **Trades and P&L** | Simulated (paper) trade blotter and P&L by strategy, sport, day and week, with CSV export | M |
| **Data health** | Collection status per source, last successful scrape, failure counts, data gaps, unmatched events | M |
| **Matching review** | The mismatch screen from FD-04 | M |
| **Settings** | Collection intervals, competition whitelist, commission, fill model, stale-data limit, alert email address, proxies, Betfair credentials status | M |

Design requirements:
- Desktop only, with a dark mode.
- A price chart must make it easy to see where bet365 sits against other bookmakers and against the exchange.
- Every figure that depends on a setting (commission, fill model) states the setting in use.

### 8.7 Security and access

| ID | Requirement | Priority |
|---|---|---|
| SE-01 | Betfair credentials, app key, certificates, proxy credentials and the database password are stored in **Azure Key Vault** and given to the apps as environment variables, never in source code or the repository | M |
| SE-02 | The dashboard requires sign-in with Phil's **Microsoft work account (Entra ID)**. Only one allowed email address and tenant can sign in | M |
| SE-03 | Multi-factor authentication, enforced in Microsoft Entra rather than in the app | S |
| SE-04 | All traffic over HTTPS | M |
| SE-05 | The database is not directly exposed to the internet | M |

---

## 9. Strategy 1: bet365 sharp-pricing

This is the first strategy and the template for the builder.

### 9.1 Theory
bet365 prices sharply. When bet365 is the only bookmaker at the lowest price on a selection, the rest of the market, including the Betfair Exchange, should move towards bet365's price.

### 9.2 Signal rules (all parameters editable)

A selection qualifies when **both** conditions hold:

1. **bet365 is the sole lowest price.** Every other bookmaker's price is higher. There is no minimum gap by default.
2. **The Betfair back price is at least 25% higher than bet365's price**, calculated as (Betfair back price - bet365 price) / bet365 price >= 25%.

### 9.3 Simulated trade

1. **Entry:** back the selection on Betfair at the current exchange back price (the stake is fixed by the stake setting).
2. **Hedge order:** place a **lay** order at bet365's price and leave it **unmatched**, waiting to be matched.
3. **If the lay is matched** before kick-off, the profit is locked in on both outcomes (pre-commission).
4. **If the lay is not matched** before the start (kick-off or the off), the lay is cancelled and the back bet is treated as an **unhedged position settled on the actual result**. This is a confirmed decision. The test is whether the hedge completes **before the start**, so a lay that would only have matched after the start does not count as a hit.

### 9.4 Definitions

- **Hit** = the lay order is matched **before the start** (pre-start completion).
- **Hit rate** = hits / simulated trades.
- **ROI** = total P&L after commission / total stake. Unhedged trades settle on the actual result.
- Both figures are always shown with the number of trades.

### 9.5 Fill model

Whether an unmatched lay would really have matched can't be known exactly from 30-minute snapshots, which are coarse outside the final hour. Within a 30-minute gap the price may have touched the lay price and moved away unseen, so the conservative model will under-count hits. The default 5-minute collection in the final hour (DC-04) reduces this where it matters most, though earlier gaps remain coarse. The backtester therefore has a **fill model** setting:

| Model | Rule | Use |
|---|---|---|
| **Conservative (default)** | The lay counts as matched only if the exchange's best back price at a snapshot is **at or below** the lay price **and** traded volume at or beyond that price is recorded | Realistic floor |
| **Standard** | Matched if the exchange's best back price or last traded price reaches or crosses the lay price at any snapshot | Middle estimate |
| **Optimistic** | Matched if the price touches the lay price between snapshots (interpolated) | Upper bound, for comparison only |

Showing results under all three models makes it clear whether a profitable result depends on optimistic assumptions.

### 9.6 Known data limitations to display
- Oddschecker does not show exchange liquidity. The platform must use the Betfair API for the matchable stake at the Betfair price.
- Oddschecker may show a stale or lagged Betfair price. For this reason the exchange price always comes from the Betfair API.
- A large gap to bet365 may simply reflect news (team or jockey changes) rather than a mispricing. The platform records the time-to-kick-off so the user can test whether results differ close to the off.

---

## 10. Non-functional requirements

| Area | Requirement |
|---|---|
| **Hosting** | Microsoft Azure |
| **Availability** | Runs 24/7. Collection continues without user action. Target 99% uptime for collection during the pre-match window |
| **Freshness** | A new opportunity appears on the dashboard within **1 minute** of the snapshot being stored |
| **Data integrity** | No silent gaps. Every missed collection cycle is recorded and visible on the Data health screen |
| **Retention** | All data is kept indefinitely |
| **Reproducibility** | Backtests are deterministic (BT-09) |
| **Performance** | Dashboard pages load in under 3 seconds for typical queries. A backtest over the full history finishes in under 2 minutes, or runs in the background with progress shown |
| **Observability** | Application logs and metrics in Azure monitoring, with alerts on failures |
| **Cost control** | Monthly Azure and proxy spend is visible, with spend shown for information. **No budget cap is set** |
| **Time handling** | Store UTC, display UK time, and handle the clock change in March and October correctly |
| **Maintainability** | Code kept in the project's code folder, split into collectors, storage, strategy engine, backtester, API and dashboard, so each can change independently |

---

## 11. Architecture overview

The full stack, with every dependency locked to an exact version, is in **`Tech_Stack.md`**. That document takes precedence over this section for technical choices.

```
 Oddschecker (Playwright)        Betfair Exchange API
         |                              |
              Worker (TypeScript, always on)
   collectors - event matching - strategy engine - backtests - paper trades - alerts
                         |
     Azure Database for PostgreSQL 18 (price snapshots partitioned by month)
                         |
       Web app (Next.js 16 App Router: dashboard + API + Entra ID sign-in)
```

| Component | Decision |
|---|---|
| Web app | Next.js 16 (App Router), React 19, TypeScript, Tailwind 4, shadcn/ui, ECharts for charts |
| Worker | TypeScript process run with `tsx`, always on in Azure Container Apps |
| Scraping | Playwright with headless Chromium |
| Betfair access | Thin custom client using built-in `fetch`. No third-party Betfair library |
| Database | Azure Database for PostgreSQL Flexible Server, PostgreSQL 18, native monthly partitioning (no TimescaleDB) |
| ORM | Prisma 7 |
| Authentication | next-auth 4 with Microsoft Entra ID (Phil's Microsoft work account), single allowed user, MFA enforced in Entra |
| AI | Claude API: Haiku for event and selection matching, Opus for result explanations, plain-English strategy building and daily summaries |
| Hosting | Azure Container Apps (web and worker), Container Registry, Key Vault, Log Analytics |
| Email | Azure Communication Services Email over SMTP, using nodemailer |
| Delivery | GitHub, GitHub Actions, Bicep for infrastructure |
| Package manager and runtime | npm, Node.js 26.14.0 |

### AI features in v1 (added in this version)

| Feature | Notes |
|---|---|
| Event and selection name matching | Haiku suggests matches with a confidence score. Suggestions go to the matching review screen and are never written straight into trading data |
| Backtest explanation | Opus explains a result in plain English from the summary statistics and sample size |
| Plain-English strategy builder | Opus turns a description into a strategy that must pass the same validation as the rule builder. It is shown for review and is never saved automatically |
| Daily summary | Opus writes a short summary of collection health, new signals and paper results |

The AI explains and suggests. It never changes backtest numbers and never places a bet.

### Indicative data volume
Assuming a few hundred events live at any time, around 20 bookmakers, 3 to 20 selections per market, and a 30-minute interval, the platform stores in the order of **hundreds of thousands to millions of rows per day**. This is manageable for PostgreSQL but is the reason for time-series partitioning and for an indefinite-retention plan to be reviewed against cost after the first month of real data.

### Core data entities
Competition, Event, Market, Selection, Bookmaker, Snapshot (market-level capture time), OddsPrice (snapshot x selection x bookmaker), ExchangePrice (snapshot x selection: back and lay ladder top, last traded, volume), MatchAlias, Strategy, StrategyVersion, BacktestRun, Signal, SimulatedTrade, Settings, AlertLog, CollectionLog.

---

## 12. Success measures

| Measure | Target |
|---|---|
| Collection success rate (cycles completed / cycles scheduled) | >= 98% |
| Events with a confident Oddschecker-to-Betfair match | >= 95% automatically, the rest resolved manually within a day |
| Time from snapshot to opportunity shown | < 1 minute |
| Missed collection cycles (two or more in a row) in the pre-match window | Rare, always visible and always explained |
| Strategy 1 tested with an adequate sample | Enough simulated trades for the confidence range on ROI to be meaningfully narrow (the dashboard shows this) |
| Overall objective | At least one strategy shows **positive ROI after commission under the conservative fill model** with a meaningful sample, which is the entry gate to v2 |

---

## 13. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| **Oddschecker blocks or changes the site** | Loss of the bookmaker data, which is the core input | Adapter interface (DC-08), paid proxies or scraping service, layout-change detection, fallback to a paid odds API |
| **Scraping terms of service.** Oddschecker's terms may prohibit scraping. The owner has accepted this risk | Account or IP blocking, possible legal exposure | Owner has accepted the risk. Keep the request rate polite, and keep a paid API as the fallback |
| **Backtest results are over-optimistic** | A strategy looks profitable but loses real money | Conservative fill model by default, results under all fill models, confidence ranges, forward (paper) testing before v2 |
| **Too little data early on** | Early results are noise | Always show sample size, warn on small samples, don't act on early results |
| **Thin exchange liquidity** | A signal exists but can't be traded at the price shown | Collect liquidity and sizes, and include a minimum-liquidity condition |
| **Stale or mismatched prices** | False signals | Timestamps on every price, stale-data flag, Betfair prices from the API only |
| **Event and selection mismatches** | Wrong comparisons | Matching confidence scores, manual override screen, exclusion of unmatched events |
| **Betfair API limits or login problems** | Gaps in exchange data | Rate-limit handling, automatic re-login, failure alerts |
| **Storage cost grows** | Higher monthly cost | Time-series partitioning, a cost alert, a retention review after one month |
| **Betfair account or API restrictions** | Loss of data access or of betting ability in v2 | Confirm the app key type and the API terms before building v2 |
| **Single point of failure (one developer, one user)** | Long outage | Backups, infrastructure documented in the repository |

### Compliance notes (for the owner to confirm)
These are noted, not advised on: Betfair API terms of use and data-use rules, Oddschecker terms of use, UK gambling record-keeping and tax treatment of any winnings, and Azure data-hosting terms. The PRD does not assess any of them.

---

## 14. Assumptions, decisions and open questions

### 14.1 Decisions confirmed by the owner

| # | Decision |
|---|---|
| 1 | A brand-new project. It does not build on any earlier prototype or tool |
| 2 | Single user (the owner) for now |
| 3 | First strategy is the bet365 sharp-pricing theory. More strategies later through the framework |
| 4 | Strategies are defined by the user through a UI rule builder |
| 5 | Result metrics for now are hit rate and ROI |
| 6 | Backtests use only data collected by the platform. **No historic file ingestion tool** |
| 7 | Sports: football (win / lose / draw) and horse racing. Pre-match only |
| 8 | Oddschecker scraping is accepted. A paid account or service may be needed. The owner will pay for proxies |
| 9 | As many bookmakers as possible, bet365 is essential |
| 10 | Default collection every **30 minutes** until the final hour before the start, then every **5 minutes** in the final hour. Both are settings |
| 11 | Exchange prices come from the Betfair API |
| 12 | Betfair access is the Exchange API |
| 13 | Event matching is automatic with manual override |
| 14 | **No betting in v1.** Real bet placement is v2 |
| 15 | Order types for v2 are back and lay only, with the option to leave orders unmatched |
| 16 | Risk controls (max stake, daily exposure, kill switch, minimum liquidity, stale-price block) are required for v2, with an option to block trades on stale data |
| 17 | Stakes are fixed and / or a percentage of bank |
| 18 | Commission is a setting |
| 19 | Paper trading is wanted |
| 20 | Screens: opportunities, price history, strategy and backtest results, trade blotter, P&L, settings |
| 21 | P&L views by strategy, sport, day and week with export |
| 22 | Alerts by email for now |
| 23 | Desktop only |
| 24 | Hosted on Azure. Next.js (App Router) front end, PostgreSQL database, Microsoft Entra ID sign-in, Claude API for AI features, as set out in `Tech_Stack.md` |
| 25 | Output format for this document is Markdown, stored in the Documents folder. Code goes in the project root folder |
| 26 | **The complete MVP is due on 18 December 2026** |
| 27 | **Football and horse racing are built together**, not in sequence |
| 28 | Initial coverage is **Premier League football** and **all UK racing meetings**. Other football competitions are added later through the whitelist |
| 29 | Horse racing is **Win markets only** |
| 30 | The Betfair app key is **live** |
| 31 | Faster collection in the final hour before the start is **on by default at 5 minutes** (revised from "off by default"), and configurable |
| 32 | For Strategy 1, an unmatched lay becomes an **unhedged result**, and the success test is **completion before the start** |
| 33 | **Paper trading runs automatically** on every active strategy in v1 |
| 34 | **No monthly budget is set.** Spend is shown in the dashboard but not capped |
| 35 | **Build hours per week are not a constraint** on the plan |

### 14.2 Assumptions made while writing this PRD
These came from defaults I proposed and the owner did not change. Please confirm or correct them.

| # | Assumption |
|---|---|
| A1 | Paper trading (simulated trades recorded automatically when a signal fires) is part of v1. **Confirmed (Q9).** No real-money betting in v1 |
| A2 | The risk controls and the order types are specified in this PRD for completeness but built in v2, alongside live betting |
| A3 | Stack: **superseded.** The stack is now Next.js, PostgreSQL 18 and TypeScript throughout, as set out in `Tech_Stack.md` |
| A4 | The dashboard needs a login (it will be internet-reachable in Azure), with MFA recommended |
| A5 | Data is kept indefinitely, with the cost reviewed after one month |
| A6 | Opportunities appear within 1 minute of a snapshot |
| A7 | The build is done by the owner with AI assistance, so requirements are written to be precise and testable |
| A8 | Out of scope for v1: in-play, live betting, other exchanges, multi-user, mobile, further sports |
| A9 | The Betfair commission default is 5% |

### 14.3 Open items

**None.** All questions are answered and recorded in 14.1.

Items to watch, which are consequences of the decisions rather than questions:

- **Collection is coarser before the final hour.** Strategy 1 depends on whether a lay order is matched before the start. With 5-minute collection in the final hour, the critical window is covered well, but hits that would occur earlier than an hour out are measured at 30-minute resolution and may be under-counted by the conservative fill model. Signals found earlier in the day will therefore have less reliable results than those found in the final hour. The dashboard can break results down by time-to-start (BT-05) so you can see this directly.
- **No budget cap.** Azure and any proxy or scraping service costs will be visible but won't stop collection. The dashboard shows spend so you can decide when to act.


---

## 15. Release plan

**The complete MVP is due on Friday 18 December 2026**, which is 16 days from the date of this draft. Football and horse racing are built together.

| Milestone | Scope | Target date |
|---|---|---|
| **M0: Foundations** | Azure environment, database, secrets, project structure in the code folder | Fri 4 Dec |
| **M1: Collect (football and racing)** | Betfair collector, Oddschecker collector, event matching, mismatch screen, data health screen. **Data starts accumulating here** | Tue 8 Dec |
| **M2: See the data** | Events and price history screen, live opportunities screen, settings | Fri 11 Dec |
| **M3: Test** | Strategy builder, Strategy 1 template, backtester (hit rate, ROI), fill models, results screen | Tue 15 Dec |
| **M4: Paper trade and alert** | Automatic simulated trades, P&L screen, email alerts, collection-failure alerts | Thu 17 Dec |
| **M5: Harden and release** | Backups, monitoring, security check, bug fixing | Fri 18 Dec |
| **v2** | Live bet placement through the Betfair API with risk controls | Not scheduled |

These dates are indicative.

### Scope risk
Covering two sports, every UK meeting, a rule builder, a backtester and alerts in 16 days is ambitious. Narrowing football to the Premier League, and collecting every 30 minutes, reduces the load on the collectors and storage. If time runs short, cut in this order, and keep collection safe above everything else:

1. Drop M2 extras: chart polish, dark mode.
2. Drop the S and C requirements (breakdowns, confidence ranges, result comparison, CSV export).
3. Ship the strategy builder as a fixed Strategy 1 template with editable parameters, and move the general rule builder to just after the MVP date.
4. Ship email alerts as a basic version, with the hourly rate limit only.

**Not to be cut:** collection (M1), event matching, the data health screen, the stale-data flag, and the backtest sample-size warning.

### What "MVP complete" will and won't mean
Collection starts around 8 December, so by 18 December the platform will hold roughly **10 days of data**. The MVP will be a working platform, but it will **not** yet be able to say whether Strategy 1 is profitable. That needs weeks of data. The dashboard will show the sample size so that early numbers aren't over-trusted.

**Recommendation:** get collection (M1) running as early as possible and don't wait for the dashboard. Each day of data collected early is a day of testing you can't recover later.

---

## 16. Glossary

- **Back / lay:** to back is to bet on an outcome to happen. To lay is to bet against it, acting as the bookmaker on the exchange.
- **Back price:** the odds at which a selection can be backed.
- **Decimal odds:** a price of 3.00 returns 3 for each 1 staked, including the stake.
- **ROI:** return on investment: profit divided by total amount staked.
- **Hit rate:** the percentage of simulated trades that achieved their objective.
- **Sole lowest price:** a bookmaker's price is lower than every other bookmaker's price on that selection.
- **Matched / unmatched:** an exchange order is matched when another user takes the other side, and unmatched while it waits.
- **Fill model:** the rule used to decide whether an unmatched order would have been matched.
- **Paper trading:** recording simulated trades with no real money involved.
- **Commission:** the percentage Betfair charges on net winnings in a market.
