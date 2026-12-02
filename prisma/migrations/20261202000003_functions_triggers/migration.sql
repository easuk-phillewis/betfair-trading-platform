-- =====================================================================
-- 0003 functions and triggers
--   * set_updated_at          keeps updated_at current
--   * prevent_mutation        makes raw/append-only tables immutable
--   * prevent_hard_delete     nothing important is ever deleted; use the flag
--   * audit_row_change        audit trail for strategies, settings, etc.
--   * record_selection_status keeps selection status history (non-runners)
--   * claim_next_job / release_stale_jobs   the jobs table queue
--   * app_current_user_id     the signed-in user, for RLS
--   * seed_default_settings / upsert_user_on_signin   first sign-in
-- =====================================================================

-- ---------- The signed-in user, set per transaction by the web app ----------
CREATE OR REPLACE FUNCTION app_current_user_id() RETURNS uuid
LANGUAGE sql STABLE
AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

-- ---------- updated_at ----------
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

-- ---------- immutability ----------
CREATE OR REPLACE FUNCTION prevent_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% is immutable: % is not allowed. Store a correction as a new row instead.',
        TG_TABLE_NAME, TG_OP USING ERRCODE = 'restrict_violation';
END;
$$;

-- ---------- no hard deletes ----------
CREATE OR REPLACE FUNCTION prevent_hard_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Rows in % cannot be deleted. Set the delete/archive flag instead.', TG_TABLE_NAME
        USING ERRCODE = 'restrict_violation';
END;
$$;

-- ---------- audit ----------
-- Pass the primary-key column name as the first trigger argument (default 'id').
CREATE OR REPLACE FUNCTION audit_row_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    pk_col  text := COALESCE(TG_ARGV[0], 'id');
    old_j   jsonb;
    new_j   jsonb;
    ent_id  text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        new_j := to_jsonb(NEW);
        ent_id := new_j ->> pk_col;
    ELSIF TG_OP = 'UPDATE' THEN
        old_j := to_jsonb(OLD);
        new_j := to_jsonb(NEW);
        IF old_j = new_j THEN RETURN NEW; END IF;
        ent_id := new_j ->> pk_col;
    ELSE
        old_j := to_jsonb(OLD);
        ent_id := old_j ->> pk_col;
    END IF;
    INSERT INTO audit_log (user_id, db_role, entity_type, entity_id, action, old_values, new_values)
    VALUES (app_current_user_id(), session_user, TG_TABLE_NAME, ent_id, TG_OP, old_j, new_j);
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;

-- ---------- selection status history (non-runners, winners, losers) ----------
CREATE OR REPLACE FUNCTION record_selection_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
        INSERT INTO selection_status_history (selection_id, status, changed_at)
        VALUES (NEW.id, NEW.status, COALESCE(NEW.status_changed_at, now()));
    END IF;
    RETURN NEW;
END;
$$;

-- ---------- job queue ----------
CREATE OR REPLACE FUNCTION claim_next_job(p_worker text, p_types job_type[] DEFAULT NULL)
RETURNS SETOF jobs
LANGUAGE plpgsql AS $$
BEGIN
    RETURN QUERY
    UPDATE jobs j
       SET status       = 'RUNNING',
           locked_by    = p_worker,
           locked_at    = now(),
           heartbeat_at = now(),
           started_at   = COALESCE(j.started_at, now()),
           attempts     = j.attempts + 1
     WHERE j.id = (
            SELECT q.id
              FROM jobs q
             WHERE q.status = 'QUEUED'
               AND q.run_after <= now()
               AND (p_types IS NULL OR q.type = ANY (p_types))
             ORDER BY q.priority, q.created_at
             FOR UPDATE SKIP LOCKED
             LIMIT 1)
    RETURNING j.*;
END;
$$;

-- Re-queue jobs whose worker stopped sending heartbeats; fail them if attempts are used up.
CREATE OR REPLACE FUNCTION release_stale_jobs(p_timeout interval DEFAULT interval '10 minutes')
RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
    n integer;
BEGIN
    WITH stale AS (
        UPDATE jobs
           SET status      = CASE WHEN attempts >= max_attempts THEN 'FAILED'::job_status ELSE 'QUEUED'::job_status END,
               error       = CASE WHEN attempts >= max_attempts THEN 'Worker stopped responding; attempts exhausted' ELSE error END,
               finished_at = CASE WHEN attempts >= max_attempts THEN now() ELSE NULL END,
               locked_by   = NULL,
               locked_at   = NULL
         WHERE status = 'RUNNING'
           AND heartbeat_at < now() - p_timeout
        RETURNING 1)
    SELECT count(*) INTO n FROM stale;
    RETURN n;
END;
$$;

-- ---------- default settings ----------
CREATE OR REPLACE FUNCTION seed_default_settings(p_user_id uuid) RETURNS void
LANGUAGE sql AS $$
    INSERT INTO settings (user_id, key, value) VALUES
        (p_user_id, 'collection.default_interval_minutes',      '30'::jsonb),
        (p_user_id, 'collection.final_hour.enabled',            'true'::jsonb),
        (p_user_id, 'collection.final_hour.window_minutes',     '60'::jsonb),
        (p_user_id, 'collection.final_hour.interval_minutes',   '5'::jsonb),
        (p_user_id, 'data.stale_after_intervals',               '2'::jsonb),
        (p_user_id, 'commission.rate',                          '0.05'::jsonb),
        (p_user_id, 'backtest.default_fill_model',              '"CONSERVATIVE"'::jsonb),
        (p_user_id, 'backtest.min_trades_for_confidence',       '30'::jsonb),
        (p_user_id, 'alerts.email_to',                          '""'::jsonb),
        (p_user_id, 'alerts.max_per_hour',                      '10'::jsonb),
        (p_user_id, 'paper.default_stake_mode',                 '"FIXED"'::jsonb),
        (p_user_id, 'paper.default_stake_value',                '10'::jsonb),
        (p_user_id, 'paper.default_starting_bank',              '1000'::jsonb),
        (p_user_id, 'ui.timezone',                              '"Europe/London"'::jsonb)
    ON CONFLICT (user_id, key) DO NOTHING;
$$;

-- ---------- first sign-in: single-user guard ----------
-- SECURITY DEFINER so the web role can create the one allowed user without
-- having INSERT rights on the users table. A second, different user is refused.
CREATE OR REPLACE FUNCTION upsert_user_on_signin(
    p_entra_object_id text,
    p_tenant_id       text,
    p_email           text,
    p_display_name    text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
    v_id uuid;
BEGIN
    SELECT id INTO v_id FROM users WHERE entra_object_id = p_entra_object_id;
    IF FOUND THEN
        UPDATE users
           SET last_sign_in_at = now(),
               email           = p_email,
               display_name    = COALESCE(p_display_name, display_name),
               tenant_id       = p_tenant_id
         WHERE id = v_id AND is_active;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'User is disabled' USING ERRCODE = 'insufficient_privilege';
        END IF;
        RETURN v_id;
    END IF;
    IF EXISTS (SELECT 1 FROM users) THEN
        RAISE EXCEPTION 'This platform is single-user: a different user already exists'
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    INSERT INTO users (entra_object_id, tenant_id, email, display_name, last_sign_in_at)
    VALUES (p_entra_object_id, p_tenant_id, p_email, p_display_name, now())
    RETURNING id INTO v_id;
    PERFORM seed_default_settings(v_id);
    INSERT INTO trading_controls (user_id) VALUES (v_id);
    INSERT INTO risk_limits (user_id) VALUES (v_id);
    RETURN v_id;
END;
$$;

-- ======================= Triggers =======================

-- updated_at
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'users','settings','bookmakers','competitions','participants','events','markets','selections',
        'selection_benchmarks','jobs','strategies','backtest_runs','simulated_trades',
        'trading_controls','risk_limits','orders']
    LOOP
        EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
                       t || '_set_updated_at', t);
    END LOOP;
END $$;

-- immutable (raw and append-only data)
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'market_snapshots','bookmaker_prices','exchange_prices','selection_status_history',
        'strategy_versions','signals','paper_bank_ledger','audit_log','ai_usage_log',
        'data_corrections','order_fills','order_events']
    LOOP
        EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION prevent_mutation()',
                       t || '_immutable', t);
    END LOOP;
END $$;

-- no hard deletes on core tables (flag instead)
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'users','competitions','participants','events','markets','selections','strategies',
        'backtest_runs','simulated_trades','orders','alert_events','daily_summaries','match_candidates']
    LOOP
        EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION prevent_hard_delete()',
                       t || '_no_delete', t);
    END LOOP;
END $$;

-- audit trail
CREATE TRIGGER strategies_audit      AFTER INSERT OR UPDATE ON strategies      FOR EACH ROW EXECUTE FUNCTION audit_row_change('id');
CREATE TRIGGER settings_audit        AFTER INSERT OR UPDATE ON settings        FOR EACH ROW EXECUTE FUNCTION audit_row_change('key');
CREATE TRIGGER competitions_audit    AFTER UPDATE ON competitions              FOR EACH ROW EXECUTE FUNCTION audit_row_change('id');
CREATE TRIGGER bookmakers_audit      AFTER UPDATE ON bookmakers                FOR EACH ROW EXECUTE FUNCTION audit_row_change('id');
CREATE TRIGGER risk_limits_audit     AFTER INSERT OR UPDATE ON risk_limits     FOR EACH ROW EXECUTE FUNCTION audit_row_change('user_id');
CREATE TRIGGER trading_controls_audit AFTER INSERT OR UPDATE ON trading_controls FOR EACH ROW EXECUTE FUNCTION audit_row_change('user_id');

-- selection status history
CREATE TRIGGER selections_status_history AFTER INSERT OR UPDATE OF status ON selections
    FOR EACH ROW EXECUTE FUNCTION record_selection_status();
