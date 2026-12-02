-- =====================================================================
-- 0002 partitions: monthly partitions for the three price-history tables.
-- Partition boundaries are calendar months in UTC.
-- The worker calls create_monthly_partitions() once a day (and at start-up)
-- so partitions always exist ahead of time. A DEFAULT partition is a safety
-- net only: if rows land there, create the missing partition and move them.
-- =====================================================================

CREATE OR REPLACE FUNCTION create_monthly_partitions(
    p_months_ahead integer DEFAULT 3,
    p_from         date    DEFAULT (now() AT TIME ZONE 'UTC')::date
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
    parent      text;
    m           integer;
    month_start timestamptz;
    month_end   timestamptz;
    part_name   text;
    created     integer := 0;
BEGIN
    FOREACH parent IN ARRAY ARRAY['market_snapshots', 'bookmaker_prices', 'exchange_prices'] LOOP
        FOR m IN 0..p_months_ahead LOOP
            month_start := (date_trunc('month', p_from::timestamp) + make_interval(months => m)) AT TIME ZONE 'UTC';
            month_end   := (date_trunc('month', p_from::timestamp) + make_interval(months => m + 1)) AT TIME ZONE 'UTC';
            part_name   := format('%s_p%s', parent, to_char(month_start AT TIME ZONE 'UTC', 'YYYYMM'));
            IF to_regclass(format('public.%I', part_name)) IS NULL THEN
                EXECUTE format(
                    'CREATE TABLE public.%I PARTITION OF public.%I FOR VALUES FROM (%L) TO (%L)',
                    part_name, parent, month_start, month_end);
                created := created + 1;
            END IF;
        END LOOP;
    END LOOP;
    RETURN created;
END;
$$;

-- Safety-net default partitions
CREATE TABLE market_snapshots_default PARTITION OF market_snapshots DEFAULT;
CREATE TABLE bookmaker_prices_default PARTITION OF bookmaker_prices DEFAULT;
CREATE TABLE exchange_prices_default  PARTITION OF exchange_prices  DEFAULT;

-- Current month and the next three
SELECT create_monthly_partitions(3);
