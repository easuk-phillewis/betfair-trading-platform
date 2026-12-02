-- =====================================================================
-- 0004 database roles, privileges, row-level security and views
--
-- Roles (created here WITHOUT passwords. Set passwords out-of-band, e.g. in the
-- deployment pipeline: ALTER ROLE app_web PASSWORD '...'):
--   app_web       the Next.js web app. Reads market data, reads and writes only
--                 its own user's rows (RLS), creates jobs. No DELETE anywhere.
--   app_worker    the collector/worker. Writes market data and results.
--                 Works across all rows (RLS policy allows it). No DELETE.
--   app_readonly  reporting. SELECT only, scoped by RLS to the user's rows.
-- The migration/owner role (the Prisma connection) owns the tables and
-- bypasses RLS. It is not used by the running applications.
--
-- How the web app identifies the user to the database (per request, inside a
-- transaction, so it is safe with connection pooling):
--     SELECT set_config('app.user_id', '<users.id>', true);
-- If it is not set, app_current_user_id() is NULL and RLS returns no rows.
-- =====================================================================

DO $$
DECLARE r text;
BEGIN
    FOREACH r IN ARRAY ARRAY['app_web', 'app_worker', 'app_readonly'] LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
            EXECUTE format('CREATE ROLE %I LOGIN NOINHERIT', r);
        END IF;
    END LOOP;
END $$;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO app_web, app_worker, app_readonly;

-- ---------- Table privileges ----------
GRANT SELECT ON ALL TABLES IN SCHEMA public TO app_web, app_worker, app_readonly;

-- web app: configuration the user edits, and requests for work
GRANT INSERT, UPDATE ON settings, strategies TO app_web;
GRANT INSERT         ON strategy_versions, backtest_runs, jobs, participant_aliases, data_corrections TO app_web;
GRANT UPDATE         ON jobs, match_candidates, trading_controls, risk_limits TO app_web;
GRANT UPDATE (is_enabled)                          ON competitions TO app_web;
GRANT UPDATE (is_active)                           ON bookmakers   TO app_web;
GRANT UPDATE (participant_id)                      ON selections   TO app_web;
GRANT UPDATE (home_participant_id, away_participant_id) ON events  TO app_web;
GRANT INSERT         ON participants TO app_web;
GRANT INSERT         ON daily_summaries TO app_web;    -- v1: summaries are written by the worker; kept for manual regeneration

-- worker: collects data, matches, runs strategies, settles trades, sends alerts
GRANT INSERT ON market_snapshots, bookmaker_prices, exchange_prices, collection_runs, collection_errors,
                competitions, participants, participant_aliases, events, markets, selections,
                selection_benchmarks, bookmakers, match_candidates, jobs, backtest_runs,
                signals, simulated_trades, paper_bank_ledger, alert_events, ai_usage_log,
                daily_summaries, data_corrections TO app_worker;
GRANT UPDATE ON collection_runs, competitions, participants, events, markets, selections,
                selection_benchmarks, bookmakers, match_candidates, jobs, backtest_runs,
                simulated_trades, alert_events TO app_worker;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_worker;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_web;

-- ---------- Function privileges ----------
REVOKE ALL ON FUNCTION create_monthly_partitions(integer, date)                         FROM PUBLIC;
REVOKE ALL ON FUNCTION claim_next_job(text, job_type[])                                  FROM PUBLIC;
REVOKE ALL ON FUNCTION release_stale_jobs(interval)                                      FROM PUBLIC;
REVOKE ALL ON FUNCTION seed_default_settings(uuid)                                       FROM PUBLIC;
REVOKE ALL ON FUNCTION upsert_user_on_signin(text, text, text, text)                     FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_monthly_partitions(integer, date)  TO app_worker;
GRANT EXECUTE ON FUNCTION claim_next_job(text, job_type[])          TO app_worker;
GRANT EXECUTE ON FUNCTION release_stale_jobs(interval)              TO app_worker;
GRANT EXECUTE ON FUNCTION upsert_user_on_signin(text, text, text, text) TO app_web;
GRANT EXECUTE ON FUNCTION app_current_user_id() TO app_web, app_worker, app_readonly;

-- ---------- Row-level security ----------
-- Tables with a user_id column: web and readonly see only their own rows,
-- the worker sees everything.
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'settings','strategies','strategy_versions','backtest_runs','signals','simulated_trades',
        'paper_bank_ledger','alert_events','daily_summaries','trading_controls','risk_limits','orders']
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO app_web USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id())', t || '_web', t);
        EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO app_readonly USING (user_id = app_current_user_id())', t || '_readonly', t);
        EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO app_worker USING (true) WITH CHECK (true)', t || '_worker', t);
    END LOOP;
END $$;

-- users: own row only. Created via upsert_user_on_signin() (SECURITY DEFINER).
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
CREATE POLICY users_web      ON users FOR SELECT TO app_web      USING (id = app_current_user_id());
CREATE POLICY users_readonly ON users FOR SELECT TO app_readonly USING (id = app_current_user_id());
CREATE POLICY users_worker   ON users FOR SELECT TO app_worker   USING (true);

-- jobs: owned through requested_by (worker-created jobs have no owner)
ALTER TABLE jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY jobs_web      ON jobs FOR ALL    TO app_web      USING (requested_by = app_current_user_id()) WITH CHECK (requested_by = app_current_user_id());
CREATE POLICY jobs_readonly ON jobs FOR SELECT TO app_readonly USING (requested_by = app_current_user_id());
CREATE POLICY jobs_worker   ON jobs FOR ALL    TO app_worker   USING (true) WITH CHECK (true);

-- audit_log and ai_usage_log: own rows (nullable user_id rows are worker-only)
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY audit_log_web      ON audit_log FOR SELECT TO app_web      USING (user_id = app_current_user_id());
CREATE POLICY audit_log_readonly ON audit_log FOR SELECT TO app_readonly USING (user_id = app_current_user_id());
CREATE POLICY audit_log_worker   ON audit_log FOR SELECT TO app_worker   USING (true);

ALTER TABLE ai_usage_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY ai_usage_log_web      ON ai_usage_log FOR SELECT TO app_web      USING (user_id = app_current_user_id());
CREATE POLICY ai_usage_log_readonly ON ai_usage_log FOR SELECT TO app_readonly USING (user_id = app_current_user_id());
CREATE POLICY ai_usage_log_worker   ON ai_usage_log FOR ALL    TO app_worker   USING (true) WITH CHECK (true);

-- v2 child tables of orders
ALTER TABLE order_fills ENABLE ROW LEVEL SECURITY;
CREATE POLICY order_fills_web      ON order_fills FOR SELECT TO app_web      USING (EXISTS (SELECT 1 FROM orders o WHERE o.id = order_id AND o.user_id = app_current_user_id()));
CREATE POLICY order_fills_readonly ON order_fills FOR SELECT TO app_readonly USING (EXISTS (SELECT 1 FROM orders o WHERE o.id = order_id AND o.user_id = app_current_user_id()));
CREATE POLICY order_fills_worker   ON order_fills FOR ALL    TO app_worker   USING (true) WITH CHECK (true);

ALTER TABLE order_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY order_events_web      ON order_events FOR SELECT TO app_web      USING (EXISTS (SELECT 1 FROM orders o WHERE o.id = order_id AND o.user_id = app_current_user_id()));
CREATE POLICY order_events_readonly ON order_events FOR SELECT TO app_readonly USING (EXISTS (SELECT 1 FROM orders o WHERE o.id = order_id AND o.user_id = app_current_user_id()));
CREATE POLICY order_events_worker   ON order_events FOR ALL    TO app_worker   USING (true) WITH CHECK (true);
GRANT INSERT ON order_fills, order_events TO app_worker;

-- Shared market and reference data (events, markets, selections, prices, bookmakers,
-- competitions, ...) has no RLS: it is not user-owned. Protection is by privileges:
-- the web role can only read it, apart from the narrow UPDATE grants above.

-- ---------- Views (security_invoker: the caller's RLS and privileges apply) ----------
CREATE VIEW v_latest_exchange_price WITH (security_invoker = true) AS
SELECT s.id AS selection_id, s.market_id, e.observed_at, e.selection_status,
       e.back1_price, e.back1_size, e.back2_price, e.back2_size, e.back3_price, e.back3_size,
       e.lay1_price,  e.lay1_size,  e.lay2_price,  e.lay2_size,  e.lay3_price,  e.lay3_size,
       e.last_traded_price, e.selection_matched,
       EXTRACT(EPOCH FROM (now() - e.observed_at))::integer AS age_seconds
  FROM selections s
  JOIN markets m ON m.id = s.market_id AND m.status <> 'CLOSED'
 CROSS JOIN LATERAL (
        SELECT x.* FROM exchange_prices x
         WHERE x.selection_id = s.id
         ORDER BY x.observed_at DESC LIMIT 1) e;

CREATE VIEW v_latest_bookmaker_price WITH (security_invoker = true) AS
SELECT s.id AS selection_id, s.market_id, b.id AS bookmaker_id, b.code AS bookmaker_code,
       p.observed_at, p.price, p.state,
       EXTRACT(EPOCH FROM (now() - p.observed_at))::integer AS age_seconds
  FROM selections s
  JOIN markets m ON m.id = s.market_id AND m.status <> 'CLOSED'
 CROSS JOIN bookmakers b
 CROSS JOIN LATERAL (
        SELECT x.observed_at, x.price, x.state FROM bookmaker_prices x
         WHERE x.selection_id = s.id AND x.bookmaker_id = b.id
         ORDER BY x.observed_at DESC LIMIT 1) p
 WHERE b.is_active;

CREATE VIEW v_strategy_performance WITH (security_invoker = true) AS
SELECT t.user_id, sv.strategy_id, t.strategy_version_id, t.mode, t.backtest_run_id,
       count(*)                                        AS trades,
       count(*) FILTER (WHERE t.hit)                   AS hits,
       round(avg(t.hit::integer)::numeric, 6)          AS hit_rate,
       sum(t.entry_stake)                              AS total_stake,
       sum(t.pnl_net)                                  AS pnl_net,
       CASE WHEN sum(t.entry_stake) > 0 THEN round(sum(t.pnl_net) / sum(t.entry_stake), 6) END AS roi
  FROM simulated_trades t
  JOIN strategy_versions sv ON sv.id = t.strategy_version_id
 WHERE t.status = 'SETTLED'
 GROUP BY t.user_id, sv.strategy_id, t.strategy_version_id, t.mode, t.backtest_run_id;

CREATE VIEW v_data_health WITH (security_invoker = true) AS
SELECT r.source,
       max(r.finished_at) FILTER (WHERE r.status IN ('SUCCESS', 'PARTIAL'))                       AS last_success_at,
       round(EXTRACT(EPOCH FROM (now() - max(r.finished_at) FILTER (WHERE r.status IN ('SUCCESS', 'PARTIAL')))) / 60) AS minutes_since_success,
       count(*) FILTER (WHERE r.started_at > now() - interval '24 hours')                         AS runs_24h,
       count(*) FILTER (WHERE r.status = 'FAILED' AND r.started_at > now() - interval '24 hours') AS failed_runs_24h
  FROM collection_runs r
 GROUP BY r.source;

GRANT SELECT ON v_latest_exchange_price, v_latest_bookmaker_price, v_strategy_performance, v_data_health
      TO app_web, app_worker, app_readonly;
