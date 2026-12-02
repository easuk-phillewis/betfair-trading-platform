-- =====================================================================
-- Betfair Trading Platform: 0001 init (enums + tables)
-- Hand-written. Prisma cannot create partitioned tables, so this SQL is the
-- source of truth for the database. prisma/schema.prisma mirrors it.
-- Conventions:
--   * Entity tables use uuid keys (gen_random_uuid()). High-volume tables use
--     bigint keys from explicit sequences (works with partitioned tables).
--   * Every timestamp is timestamptz and is stored/handled in UTC.
--   * Odds numeric(9,2). Money numeric(14,2). Rates numeric(6,4).
--   * Nothing is hard-deleted. Rows are flagged (deleted_at) instead.
-- =====================================================================

-- ---------- Enums ----------
CREATE TYPE sport              AS ENUM ('FOOTBALL', 'HORSE_RACING');
CREATE TYPE competition_kind   AS ENUM ('FOOTBALL_LEAGUE', 'RACECOURSE');
CREATE TYPE event_status       AS ENUM ('SCHEDULED', 'STARTED', 'COMPLETED', 'POSTPONED', 'ABANDONED', 'CANCELLED');
CREATE TYPE market_type        AS ENUM ('MATCH_ODDS', 'WIN');
CREATE TYPE market_status      AS ENUM ('OPEN', 'SUSPENDED', 'CLOSED');
CREATE TYPE selection_status   AS ENUM ('ACTIVE', 'WINNER', 'LOSER', 'REMOVED', 'VOID');
CREATE TYPE selection_role     AS ENUM ('HOME', 'AWAY', 'DRAW', 'RUNNER');
CREATE TYPE participant_kind   AS ENUM ('TEAM', 'HORSE');
CREATE TYPE data_source        AS ENUM ('ODDSCHECKER', 'BETFAIR');
CREATE TYPE alias_source       AS ENUM ('ODDSCHECKER', 'BETFAIR', 'MANUAL');
CREATE TYPE match_origin       AS ENUM ('RULE', 'AI', 'MANUAL');
CREATE TYPE match_entity       AS ENUM ('EVENT', 'SELECTION');
CREATE TYPE match_status       AS ENUM ('PENDING', 'AUTO_ACCEPTED', 'CONFIRMED', 'REJECTED');
CREATE TYPE price_state        AS ENUM ('PRICED', 'SUSPENDED', 'NO_PRICE');
CREATE TYPE run_status         AS ENUM ('RUNNING', 'SUCCESS', 'PARTIAL', 'FAILED');
CREATE TYPE run_trigger        AS ENUM ('SCHEDULED', 'MANUAL');
CREATE TYPE collection_error_type AS ENUM ('BLOCKED', 'TIMEOUT', 'LAYOUT_CHANGED', 'NO_DATA', 'AUTH', 'RATE_LIMIT', 'OTHER');
CREATE TYPE strategy_status    AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED');
CREATE TYPE version_origin     AS ENUM ('USER', 'AI_DRAFT');
CREATE TYPE fill_model         AS ENUM ('CONSERVATIVE', 'STANDARD', 'OPTIMISTIC');
CREATE TYPE stake_mode         AS ENUM ('FIXED', 'PERCENT_OF_BANK');
CREATE TYPE unmatched_policy   AS ENUM ('UNHEDGED_RESULT');
CREATE TYPE job_type           AS ENUM ('BACKTEST', 'SCRAPE_NOW', 'REMATCH', 'AI_MATCH_SUGGEST', 'AI_EXPLAIN_BACKTEST', 'AI_BUILD_STRATEGY', 'AI_DAILY_SUMMARY', 'SETTLE_PENDING');
CREATE TYPE job_status         AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED');
CREATE TYPE signal_source      AS ENUM ('BACKTEST', 'LIVE');
CREATE TYPE trade_mode         AS ENUM ('BACKTEST', 'PAPER');
CREATE TYPE trade_status       AS ENUM ('OPEN', 'HEDGED', 'UNHEDGED', 'SETTLED', 'VOID');
CREATE TYPE trade_result       AS ENUM ('WON', 'LOST', 'VOID');
CREATE TYPE bank_entry_type    AS ENUM ('INITIAL', 'TRADE_SETTLED', 'ADJUSTMENT');
CREATE TYPE alert_type         AS ENUM ('OPPORTUNITY', 'COLLECTION_FAILURE', 'DATA_STALE', 'DAILY_SUMMARY', 'TEST');
CREATE TYPE alert_status       AS ENUM ('QUEUED', 'SENT', 'FAILED', 'SUPPRESSED_RATE_LIMIT');
CREATE TYPE ai_feature         AS ENUM ('MATCHING', 'EXPLAIN_BACKTEST', 'BUILD_STRATEGY', 'DAILY_SUMMARY');
-- v2 (real betting). Created now, unused in v1.
CREATE TYPE order_side         AS ENUM ('BACK', 'LAY');
CREATE TYPE order_status       AS ENUM ('PENDING', 'PLACED', 'PARTIALLY_MATCHED', 'MATCHED', 'CANCELLED', 'FAILED', 'EXPIRED');
CREATE TYPE order_persistence  AS ENUM ('LAPSE', 'PERSIST', 'MARKET_ON_CLOSE');
CREATE TYPE order_origin       AS ENUM ('MANUAL', 'STRATEGY');

-- ---------- Sequences for high-volume tables ----------
CREATE SEQUENCE audit_log_id_seq;
CREATE SEQUENCE selection_status_history_id_seq;
CREATE SEQUENCE collection_runs_id_seq;
CREATE SEQUENCE collection_errors_id_seq;
CREATE SEQUENCE market_snapshots_id_seq;
CREATE SEQUENCE signals_id_seq;
CREATE SEQUENCE paper_bank_ledger_id_seq;
CREATE SEQUENCE ai_usage_log_id_seq;
CREATE SEQUENCE order_events_id_seq;

-- =====================================================================
-- 1. Identity and configuration
-- =====================================================================
CREATE TABLE users (
    id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    entra_object_id   text        NOT NULL UNIQUE,   -- 'oid' claim from Microsoft Entra ID
    tenant_id         text        NOT NULL,          -- 'tid' claim
    email             text        NOT NULL,
    display_name      text,
    is_active         boolean     NOT NULL DEFAULT true,
    last_sign_in_at   timestamptz,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_lower_key ON users (lower(email));

CREATE TABLE settings (
    user_id     uuid        NOT NULL REFERENCES users(id),
    key         text        NOT NULL,
    value       jsonb       NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, key)
);

CREATE TABLE audit_log (
    id           bigint      PRIMARY KEY DEFAULT nextval('audit_log_id_seq'),
    occurred_at  timestamptz NOT NULL DEFAULT now(),
    user_id      uuid        REFERENCES users(id),
    db_role      text        NOT NULL DEFAULT current_user,
    entity_type  text        NOT NULL,
    entity_id    text,
    action       text        NOT NULL,                -- INSERT / UPDATE / DELETE
    old_values   jsonb,
    new_values   jsonb
);
CREATE INDEX audit_log_entity_idx ON audit_log (entity_type, entity_id, occurred_at DESC);
CREATE INDEX audit_log_user_idx   ON audit_log (user_id, occurred_at DESC);

-- =====================================================================
-- 2. Reference data
-- =====================================================================
CREATE TABLE bookmakers (
    id                  integer     GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    code                text        NOT NULL UNIQUE,          -- e.g. 'bet365'
    name                text        NOT NULL,
    oddschecker_code    text        UNIQUE,
    is_active           boolean     NOT NULL DEFAULT true,
    is_reference_sharp  boolean     NOT NULL DEFAULT false,   -- bet365 for Strategy 1
    sort_order          integer     NOT NULL DEFAULT 0,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE competitions (
    id                      uuid             PRIMARY KEY DEFAULT gen_random_uuid(),
    sport                   sport            NOT NULL,
    kind                    competition_kind NOT NULL,
    name                    text             NOT NULL,    -- 'Premier League', 'Ascot'
    country_code            text,
    oddschecker_key         text,
    betfair_competition_id  text,
    is_enabled              boolean          NOT NULL DEFAULT false,   -- the collection whitelist
    created_at              timestamptz      NOT NULL DEFAULT now(),
    updated_at              timestamptz      NOT NULL DEFAULT now(),
    UNIQUE (sport, name),
    CHECK ((sport = 'FOOTBALL' AND kind = 'FOOTBALL_LEAGUE') OR (sport = 'HORSE_RACING' AND kind = 'RACECOURSE'))
);

CREATE TABLE participants (
    id               uuid             PRIMARY KEY DEFAULT gen_random_uuid(),
    kind             participant_kind NOT NULL,
    canonical_name   text             NOT NULL,
    normalised_name  text             NOT NULL,
    created_at       timestamptz      NOT NULL DEFAULT now(),
    updated_at       timestamptz      NOT NULL DEFAULT now(),
    UNIQUE (kind, normalised_name)
);

CREATE TABLE participant_aliases (
    id                uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    participant_id    uuid         NOT NULL REFERENCES participants(id),
    source            alias_source NOT NULL,
    alias             text         NOT NULL,
    normalised_alias  text         NOT NULL,
    origin            match_origin NOT NULL,
    created_at        timestamptz  NOT NULL DEFAULT now(),
    UNIQUE (source, normalised_alias, participant_id)
);
CREATE INDEX participant_aliases_lookup_idx ON participant_aliases (source, normalised_alias);

CREATE TABLE events (
    id                    uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    sport                 sport        NOT NULL,
    competition_id        uuid         NOT NULL REFERENCES competitions(id),
    name                  text         NOT NULL,          -- 'Arsenal v Chelsea' / '14:30 Ascot'
    scheduled_start       timestamptz  NOT NULL,
    status                event_status NOT NULL DEFAULT 'SCHEDULED',
    home_participant_id   uuid         REFERENCES participants(id),
    away_participant_id   uuid         REFERENCES participants(id),
    betfair_event_id      text         UNIQUE,
    oddschecker_event_key text         UNIQUE,
    collection_stopped_at timestamptz,
    created_at            timestamptz  NOT NULL DEFAULT now(),
    updated_at            timestamptz  NOT NULL DEFAULT now()
);
CREATE INDEX events_start_idx       ON events (scheduled_start);
CREATE INDEX events_competition_idx ON events (competition_id, scheduled_start);

CREATE TABLE markets (
    id                      uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id                uuid          NOT NULL REFERENCES events(id),
    market_type             market_type   NOT NULL,
    betfair_market_id       text          UNIQUE,
    oddschecker_market_key  text,
    status                  market_status NOT NULL DEFAULT 'OPEN',
    market_start            timestamptz   NOT NULL,        -- kick-off or the off
    bsp_market              boolean       NOT NULL DEFAULT false,
    number_of_winners       smallint      NOT NULL DEFAULT 1,
    is_collecting           boolean       NOT NULL DEFAULT true,
    closed_at               timestamptz,
    settled_at              timestamptz,
    created_at              timestamptz   NOT NULL DEFAULT now(),
    updated_at              timestamptz   NOT NULL DEFAULT now(),
    UNIQUE (event_id, market_type)
);
CREATE INDEX markets_start_idx  ON markets (market_start);
CREATE INDEX markets_active_idx ON markets (is_collecting, market_start) WHERE is_collecting;

CREATE TABLE selections (
    id                    uuid             PRIMARY KEY DEFAULT gen_random_uuid(),
    market_id             uuid             NOT NULL REFERENCES markets(id),
    participant_id        uuid             REFERENCES participants(id),   -- NULL until matched
    role                  selection_role   NOT NULL,
    display_name          text             NOT NULL,
    betfair_selection_id  bigint,
    oddschecker_key       text,
    sort_priority         integer,
    cloth_number          smallint,
    stall_draw            smallint,
    jockey_name           text,
    trainer_name          text,
    status                selection_status NOT NULL DEFAULT 'ACTIVE',
    status_changed_at     timestamptz,
    created_at            timestamptz      NOT NULL DEFAULT now(),
    updated_at            timestamptz      NOT NULL DEFAULT now(),
    UNIQUE (market_id, betfair_selection_id)
);
CREATE INDEX selections_market_idx      ON selections (market_id);
CREATE INDEX selections_participant_idx ON selections (participant_id);

CREATE TABLE selection_status_history (
    id            bigint           PRIMARY KEY DEFAULT nextval('selection_status_history_id_seq'),
    selection_id  uuid             NOT NULL REFERENCES selections(id),
    status        selection_status NOT NULL,
    changed_at    timestamptz      NOT NULL,                -- observed time of the change
    created_at    timestamptz      NOT NULL DEFAULT now()
);
CREATE INDEX selection_status_history_idx ON selection_status_history (selection_id, changed_at);

CREATE TABLE selection_benchmarks (
    selection_id           uuid          PRIMARY KEY REFERENCES selections(id),
    bsp                    numeric(9,2),                 -- Betfair Starting Price
    bsp_captured_at        timestamptz,
    final_pre_start_back   numeric(9,2),                 -- last values seen before the start
    final_pre_start_lay    numeric(9,2),
    final_pre_start_ltp    numeric(9,2),
    final_pre_start_at     timestamptz,
    created_at             timestamptz   NOT NULL DEFAULT now(),
    updated_at             timestamptz   NOT NULL DEFAULT now()
);

CREATE TABLE match_candidates (
    id                      uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    entity                  match_entity NOT NULL,
    source                  data_source  NOT NULL,
    source_name             text         NOT NULL,        -- name as the source shows it
    source_key              text,
    source_context          jsonb,                        -- e.g. start time, competition
    target_event_id         uuid         REFERENCES events(id),
    target_selection_id     uuid         REFERENCES selections(id),
    target_participant_id   uuid         REFERENCES participants(id),
    origin                  match_origin NOT NULL,
    confidence              numeric(4,3) CHECK (confidence BETWEEN 0 AND 1),
    ai_model                text,                         -- only the model name is kept for AI results
    status                  match_status NOT NULL DEFAULT 'PENDING',
    decided_by              uuid         REFERENCES users(id),
    decided_at              timestamptz,
    created_at              timestamptz  NOT NULL DEFAULT now(),
    CHECK ((entity = 'EVENT'     AND target_selection_id IS NULL)
        OR (entity = 'SELECTION' AND target_event_id IS NULL))
);
CREATE INDEX match_candidates_status_idx ON match_candidates (status, created_at DESC);

CREATE TABLE data_corrections (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    table_name  text        NOT NULL,
    row_key     jsonb       NOT NULL,
    field_name  text        NOT NULL,
    old_value   jsonb,
    new_value   jsonb,
    reason      text        NOT NULL,
    created_by  uuid        REFERENCES users(id),
    created_at  timestamptz NOT NULL DEFAULT now()
);

-- =====================================================================
-- 3. Collection tracking
-- =====================================================================
CREATE TABLE collection_runs (
    id                 bigint       PRIMARY KEY DEFAULT nextval('collection_runs_id_seq'),
    source             data_source  NOT NULL,
    trigger            run_trigger  NOT NULL DEFAULT 'SCHEDULED',
    status             run_status   NOT NULL DEFAULT 'RUNNING',
    started_at         timestamptz  NOT NULL DEFAULT now(),
    finished_at        timestamptz,
    interval_minutes   integer,
    markets_attempted  integer      NOT NULL DEFAULT 0,
    markets_succeeded  integer      NOT NULL DEFAULT 0,
    error_summary      text
);
CREATE INDEX collection_runs_source_idx ON collection_runs (source, started_at DESC);

CREATE TABLE collection_errors (
    id           bigint                PRIMARY KEY DEFAULT nextval('collection_errors_id_seq'),
    run_id       bigint                NOT NULL REFERENCES collection_runs(id),
    market_id    uuid                  REFERENCES markets(id),
    error_type   collection_error_type NOT NULL,
    message      text                  NOT NULL,
    occurred_at  timestamptz           NOT NULL DEFAULT now()
);
CREATE INDEX collection_errors_run_idx  ON collection_errors (run_id);
CREATE INDEX collection_errors_time_idx ON collection_errors (occurred_at DESC);

-- =====================================================================
-- 4. Price history (partitioned by month on observed_at; see migration 0002)
--    Raw values are immutable (trigger in migration 0003).
-- =====================================================================
CREATE TABLE market_snapshots (
    id                bigint        NOT NULL DEFAULT nextval('market_snapshots_id_seq'),
    market_id         uuid          NOT NULL REFERENCES markets(id),
    source            data_source   NOT NULL,
    observed_at       timestamptz   NOT NULL,
    run_id            bigint        REFERENCES collection_runs(id),
    seconds_to_start  integer,
    market_status     market_status,
    total_matched     numeric(16,2),                       -- Betfair market total matched
    PRIMARY KEY (id, observed_at)
) PARTITION BY RANGE (observed_at);
CREATE INDEX market_snapshots_market_idx ON market_snapshots (market_id, source, observed_at DESC);
CREATE INDEX market_snapshots_run_idx    ON market_snapshots (run_id);

CREATE TABLE bookmaker_prices (
    observed_at   timestamptz  NOT NULL,
    snapshot_id   bigint       NOT NULL,
    selection_id  uuid         NOT NULL REFERENCES selections(id),
    bookmaker_id  integer      NOT NULL REFERENCES bookmakers(id),
    price         numeric(9,2),
    state         price_state  NOT NULL DEFAULT 'PRICED',
    PRIMARY KEY (observed_at, snapshot_id, selection_id, bookmaker_id),
    FOREIGN KEY (snapshot_id, observed_at) REFERENCES market_snapshots (id, observed_at),
    CHECK (state <> 'PRICED' OR (price IS NOT NULL AND price > 1.00))
) PARTITION BY RANGE (observed_at);
CREATE INDEX bookmaker_prices_selection_idx ON bookmaker_prices (selection_id, bookmaker_id, observed_at DESC);
CREATE INDEX bookmaker_prices_snapshot_idx  ON bookmaker_prices (snapshot_id, observed_at);

CREATE TABLE exchange_prices (
    observed_at        timestamptz      NOT NULL,
    snapshot_id        bigint           NOT NULL,
    selection_id       uuid             NOT NULL REFERENCES selections(id),
    selection_status   selection_status NOT NULL DEFAULT 'ACTIVE',
    back1_price numeric(9,2), back1_size numeric(14,2),
    back2_price numeric(9,2), back2_size numeric(14,2),
    back3_price numeric(9,2), back3_size numeric(14,2),
    lay1_price  numeric(9,2), lay1_size  numeric(14,2),
    lay2_price  numeric(9,2), lay2_size  numeric(14,2),
    lay3_price  numeric(9,2), lay3_size  numeric(14,2),
    last_traded_price  numeric(9,2),
    selection_matched  numeric(16,2),
    PRIMARY KEY (observed_at, snapshot_id, selection_id),
    FOREIGN KEY (snapshot_id, observed_at) REFERENCES market_snapshots (id, observed_at)
) PARTITION BY RANGE (observed_at);
CREATE INDEX exchange_prices_selection_idx ON exchange_prices (selection_id, observed_at DESC);
CREATE INDEX exchange_prices_snapshot_idx  ON exchange_prices (snapshot_id, observed_at);

-- =====================================================================
-- 5. Background jobs (web app asks, worker does)
-- =====================================================================
CREATE TABLE jobs (
    id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    type           job_type    NOT NULL,
    status         job_status  NOT NULL DEFAULT 'QUEUED',
    priority       smallint    NOT NULL DEFAULT 100,        -- lower runs first
    payload        jsonb       NOT NULL DEFAULT '{}'::jsonb,
    result         jsonb,
    error          text,
    attempts       integer     NOT NULL DEFAULT 0,
    max_attempts   integer     NOT NULL DEFAULT 3,
    run_after      timestamptz NOT NULL DEFAULT now(),
    locked_by      text,
    locked_at      timestamptz,
    heartbeat_at   timestamptz,
    requested_by   uuid        REFERENCES users(id),
    created_at     timestamptz NOT NULL DEFAULT now(),
    started_at     timestamptz,
    finished_at    timestamptz,
    updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_queue_idx ON jobs (priority, run_after, created_at) WHERE status = 'QUEUED';
CREATE INDEX jobs_user_idx  ON jobs (requested_by, created_at DESC);

-- =====================================================================
-- 6. Strategies, backtests, signals, simulated (paper) trades
-- =====================================================================
CREATE TABLE strategies (
    id                   uuid            PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id              uuid            NOT NULL REFERENCES users(id),
    name                 text            NOT NULL,
    description          text,
    status               strategy_status NOT NULL DEFAULT 'DRAFT',
    alerts_enabled       boolean         NOT NULL DEFAULT false,
    paper_enabled        boolean         NOT NULL DEFAULT false,
    paper_starting_bank  numeric(14,2),
    stake_mode           stake_mode      NOT NULL DEFAULT 'FIXED',
    stake_value          numeric(14,2)   NOT NULL DEFAULT 10,
    current_version_id   uuid,
    deleted_at           timestamptz,                        -- the delete flag
    created_at           timestamptz     NOT NULL DEFAULT now(),
    updated_at           timestamptz     NOT NULL DEFAULT now(),
    CHECK (stake_value > 0)
);
CREATE UNIQUE INDEX strategies_user_name_key ON strategies (user_id, lower(name)) WHERE deleted_at IS NULL;

CREATE TABLE strategy_versions (
    id               uuid           PRIMARY KEY DEFAULT gen_random_uuid(),
    strategy_id      uuid           NOT NULL REFERENCES strategies(id),
    user_id          uuid           NOT NULL REFERENCES users(id),
    version_number   integer        NOT NULL,
    definition       jsonb          NOT NULL,                -- validated by the zod strategy schema
    definition_hash  text           NOT NULL,
    origin           version_origin NOT NULL DEFAULT 'USER',
    change_note      text,
    created_at       timestamptz    NOT NULL DEFAULT now(),
    UNIQUE (strategy_id, version_number)
);

ALTER TABLE strategies
    ADD CONSTRAINT strategies_current_version_fk
    FOREIGN KEY (current_version_id) REFERENCES strategy_versions(id),
    ADD CONSTRAINT strategies_current_version_key UNIQUE (current_version_id);

CREATE TABLE backtest_runs (
    id                   uuid             PRIMARY KEY DEFAULT gen_random_uuid(),
    run_group_id         uuid             NOT NULL,           -- one group = the same test under 3 fill models
    user_id              uuid             NOT NULL REFERENCES users(id),
    strategy_version_id  uuid             NOT NULL REFERENCES strategy_versions(id),
    job_id               uuid             REFERENCES jobs(id),
    status               job_status       NOT NULL DEFAULT 'QUEUED',
    date_from            timestamptz      NOT NULL,
    date_to              timestamptz      NOT NULL,
    fill_model           fill_model       NOT NULL,
    commission_rate      numeric(6,4)     NOT NULL,
    stake_mode           stake_mode       NOT NULL,
    stake_value          numeric(14,2)    NOT NULL,
    starting_bank        numeric(14,2),
    unmatched_policy     unmatched_policy NOT NULL DEFAULT 'UNHEDGED_RESULT',
    settings_snapshot    jsonb            NOT NULL DEFAULT '{}'::jsonb,
    signals_count        integer,
    trades_count         integer,
    hits_count           integer,
    unhedged_count       integer,
    hit_rate             numeric(7,6),
    total_stake          numeric(16,2),
    pnl_gross            numeric(16,2),
    commission_total     numeric(16,2),
    pnl_net              numeric(16,2),
    roi                  numeric(10,6),
    hit_rate_ci_low      numeric(7,6),
    hit_rate_ci_high     numeric(7,6),
    roi_ci_low           numeric(10,6),
    roi_ci_high          numeric(10,6),
    sample_warning       boolean          NOT NULL DEFAULT false,
    breakdown            jsonb,                               -- by competition / odds range / time to start
    ai_explanation       text,
    ai_explained_at      timestamptz,
    ai_model             text,
    error_message        text,
    created_at           timestamptz      NOT NULL DEFAULT now(),
    started_at           timestamptz,
    finished_at          timestamptz,
    updated_at           timestamptz      NOT NULL DEFAULT now(),
    UNIQUE (run_group_id, fill_model),
    CHECK (date_to > date_from)
);
CREATE INDEX backtest_runs_user_idx     ON backtest_runs (user_id, created_at DESC);
CREATE INDEX backtest_runs_strategy_idx ON backtest_runs (strategy_version_id);

CREATE TABLE signals (
    id                       bigint        PRIMARY KEY DEFAULT nextval('signals_id_seq'),
    user_id                  uuid          NOT NULL REFERENCES users(id),
    strategy_version_id      uuid          NOT NULL REFERENCES strategy_versions(id),
    source                   signal_source NOT NULL,
    backtest_run_id          uuid          REFERENCES backtest_runs(id),
    market_id                uuid          NOT NULL REFERENCES markets(id),
    selection_id             uuid          NOT NULL REFERENCES selections(id),
    detected_at              timestamptz   NOT NULL,
    seconds_to_start         integer,
    bookmaker_snapshot_id    bigint,
    bookmaker_snapshot_at    timestamptz,
    exchange_snapshot_id     bigint,
    exchange_snapshot_at     timestamptz,
    trigger_values           jsonb         NOT NULL,            -- the prices and gaps that satisfied the rules
    is_entry                 boolean       NOT NULL DEFAULT false,
    created_at               timestamptz   NOT NULL DEFAULT now(),
    FOREIGN KEY (bookmaker_snapshot_id, bookmaker_snapshot_at) REFERENCES market_snapshots (id, observed_at),
    FOREIGN KEY (exchange_snapshot_id,  exchange_snapshot_at)  REFERENCES market_snapshots (id, observed_at),
    CHECK ((source = 'BACKTEST') = (backtest_run_id IS NOT NULL))
);
CREATE INDEX signals_strategy_idx  ON signals (strategy_version_id, detected_at DESC);
CREATE INDEX signals_run_idx       ON signals (backtest_run_id);
CREATE INDEX signals_selection_idx ON signals (selection_id, detected_at);
CREATE INDEX signals_live_idx      ON signals (user_id, detected_at DESC) WHERE source = 'LIVE';

CREATE TABLE simulated_trades (
    id                       uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id                  uuid          NOT NULL REFERENCES users(id),
    strategy_version_id      uuid          NOT NULL REFERENCES strategy_versions(id),
    mode                     trade_mode    NOT NULL,
    backtest_run_id          uuid          REFERENCES backtest_runs(id),
    signal_id                bigint        NOT NULL REFERENCES signals(id),
    market_id                uuid          NOT NULL REFERENCES markets(id),
    selection_id             uuid          NOT NULL REFERENCES selections(id),
    entered_at               timestamptz   NOT NULL,
    seconds_to_start_entry   integer,
    entry_back_price         numeric(9,2)  NOT NULL,
    entry_stake              numeric(14,2) NOT NULL,
    lay_target_price         numeric(9,2)  NOT NULL,
    lay_stake                numeric(14,2) NOT NULL,
    fill_model               fill_model    NOT NULL,
    status                   trade_status  NOT NULL DEFAULT 'OPEN',
    hedge_matched_at         timestamptz,
    hedge_price              numeric(9,2),
    hit                      boolean,                       -- lay matched before the start
    result                   trade_result,                  -- outcome of the backed selection
    pnl_gross                numeric(14,2),
    commission               numeric(14,2),
    pnl_net                  numeric(14,2),
    settled_at               timestamptz,
    created_at               timestamptz   NOT NULL DEFAULT now(),
    updated_at               timestamptz   NOT NULL DEFAULT now(),
    CHECK ((mode = 'BACKTEST') = (backtest_run_id IS NOT NULL)),
    CHECK (entry_stake > 0 AND lay_stake > 0)
);
CREATE INDEX simulated_trades_user_idx     ON simulated_trades (user_id, mode, entered_at DESC);
CREATE INDEX simulated_trades_run_idx      ON simulated_trades (backtest_run_id);
CREATE INDEX simulated_trades_strategy_idx ON simulated_trades (strategy_version_id);
CREATE INDEX simulated_trades_open_idx     ON simulated_trades (market_id) WHERE status IN ('OPEN', 'HEDGED', 'UNHEDGED');

CREATE TABLE paper_bank_ledger (
    id                  bigint          PRIMARY KEY DEFAULT nextval('paper_bank_ledger_id_seq'),
    user_id             uuid            NOT NULL REFERENCES users(id),
    strategy_id         uuid            NOT NULL REFERENCES strategies(id),
    occurred_at         timestamptz     NOT NULL DEFAULT now(),
    entry_type          bank_entry_type NOT NULL,
    amount              numeric(14,2)   NOT NULL,
    balance_after       numeric(14,2)   NOT NULL,
    simulated_trade_id  uuid            REFERENCES simulated_trades(id),
    note                text
);
CREATE INDEX paper_bank_ledger_idx ON paper_bank_ledger (strategy_id, occurred_at, id);

-- =====================================================================
-- 7. Alerts, AI and summaries
-- =====================================================================
CREATE TABLE alert_events (
    id           uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid         NOT NULL REFERENCES users(id),
    type         alert_type   NOT NULL,
    strategy_id  uuid         REFERENCES strategies(id),
    signal_id    bigint       REFERENCES signals(id),
    subject      text         NOT NULL,
    summary      text,
    recipient    text         NOT NULL,
    status       alert_status NOT NULL DEFAULT 'QUEUED',
    error        text,
    created_at   timestamptz  NOT NULL DEFAULT now(),
    sent_at      timestamptz
);
CREATE INDEX alert_events_time_idx   ON alert_events (user_id, created_at DESC);
CREATE INDEX alert_events_status_idx ON alert_events (status, created_at);

CREATE TABLE ai_usage_log (
    id                   bigint        PRIMARY KEY DEFAULT nextval('ai_usage_log_id_seq'),
    occurred_at          timestamptz   NOT NULL DEFAULT now(),
    user_id              uuid          REFERENCES users(id),
    feature              ai_feature    NOT NULL,
    model                text          NOT NULL,
    input_tokens         integer       NOT NULL DEFAULT 0,
    output_tokens        integer       NOT NULL DEFAULT 0,
    cost_estimate_usd    numeric(10,6) NOT NULL DEFAULT 0,
    success              boolean       NOT NULL,
    error                text,
    related_entity_type  text,
    related_entity_id    text,
    job_id               uuid          REFERENCES jobs(id)
);
CREATE INDEX ai_usage_log_time_idx ON ai_usage_log (occurred_at DESC);

CREATE TABLE daily_summaries (
    id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       uuid        NOT NULL REFERENCES users(id),
    summary_date  date        NOT NULL,
    content       text        NOT NULL,
    model         text        NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, summary_date)
);

-- =====================================================================
-- 8. VERSION 2: real betting (created now, NOT used in v1)
--    Safe defaults: live betting off, kill switch on, no limits set.
-- =====================================================================
CREATE TABLE trading_controls (
    user_id               uuid        PRIMARY KEY REFERENCES users(id),
    live_betting_enabled  boolean     NOT NULL DEFAULT false,
    kill_switch_active    boolean     NOT NULL DEFAULT true,
    changed_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE risk_limits (
    user_id                  uuid          PRIMARY KEY REFERENCES users(id),
    max_stake_per_bet        numeric(14,2),
    max_exposure_per_market  numeric(14,2),
    max_daily_exposure       numeric(14,2),
    max_daily_loss           numeric(14,2),
    min_liquidity            numeric(14,2),
    max_price_age_seconds    integer,
    block_on_stale           boolean       NOT NULL DEFAULT true,
    updated_at               timestamptz   NOT NULL DEFAULT now()
);

CREATE TABLE orders (
    id                    uuid              PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id               uuid              NOT NULL REFERENCES users(id),
    origin                order_origin      NOT NULL,
    strategy_version_id   uuid              REFERENCES strategy_versions(id),
    signal_id             bigint            REFERENCES signals(id),
    simulated_trade_id    uuid              REFERENCES simulated_trades(id),
    market_id             uuid              NOT NULL REFERENCES markets(id),
    selection_id          uuid              NOT NULL REFERENCES selections(id),
    side                  order_side        NOT NULL,
    price                 numeric(9,2)      NOT NULL,
    size                  numeric(14,2)     NOT NULL,
    persistence           order_persistence NOT NULL DEFAULT 'PERSIST',
    status                order_status      NOT NULL DEFAULT 'PENDING',
    betfair_bet_id        text,
    size_matched          numeric(14,2)     NOT NULL DEFAULT 0,
    size_remaining        numeric(14,2),
    avg_price_matched     numeric(9,2),
    reason                jsonb,                          -- why it was placed, with snapshot ids
    idempotency_key       text              NOT NULL UNIQUE,
    placed_at             timestamptz,
    created_at            timestamptz       NOT NULL DEFAULT now(),
    updated_at            timestamptz       NOT NULL DEFAULT now(),
    CHECK (price > 1.00 AND size > 0)
);
CREATE INDEX orders_user_idx   ON orders (user_id, created_at DESC);
CREATE INDEX orders_market_idx ON orders (market_id, selection_id);

CREATE TABLE order_fills (
    id          uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id    uuid          NOT NULL REFERENCES orders(id),
    matched_at  timestamptz   NOT NULL,
    price       numeric(9,2)  NOT NULL,
    size        numeric(14,2) NOT NULL,
    created_at  timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX order_fills_order_idx ON order_fills (order_id, matched_at);

CREATE TABLE order_events (
    id           bigint      PRIMARY KEY DEFAULT nextval('order_events_id_seq'),
    order_id     uuid        NOT NULL REFERENCES orders(id),
    occurred_at  timestamptz NOT NULL DEFAULT now(),
    event_type   text        NOT NULL,
    payload      jsonb
);
CREATE INDEX order_events_order_idx ON order_events (order_id, occurred_at);
