-- =====================================================================
-- 0005 seed: minimum reference data. Everything else is discovered by the
-- worker (bookmakers, racecourses, events) or created at first sign-in
-- (user, default settings).
-- =====================================================================

-- bet365 is the reference bookmaker for Strategy 1. oddschecker_code is filled in by
-- the scraper when it first sees the bookmaker column.
INSERT INTO bookmakers (code, name, is_reference_sharp, sort_order)
VALUES ('bet365', 'bet365', true, 1)
ON CONFLICT (code) DO NOTHING;

-- Initial football whitelist: the Premier League only.
INSERT INTO competitions (sport, kind, name, country_code, is_enabled)
VALUES ('FOOTBALL', 'FOOTBALL_LEAGUE', 'Premier League', 'GB', true)
ON CONFLICT (sport, name) DO NOTHING;

-- UK racecourses are inserted (is_enabled = true) by the worker's discovery job.
