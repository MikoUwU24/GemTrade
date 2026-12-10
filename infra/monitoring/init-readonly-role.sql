-- Provision the least-privilege read-only Postgres role used by Grafana's `Sức khỏe dữ liệu` dashboard (P8.1, E9, N2).
-- Grants SELECT strictly on the 6 tables queried by data-health.json (never users/sessions/auth_tokens).
-- Usage (pass password via psql variable, never hardcode in repo):
--   docker exec -i gemtrade-postgres-1 psql -U gemtrade -d gemtrade -v ON_ERROR_STOP=1 \
--     -v grafana_pg_password="$GRAFANA_PG_PASSWORD" < infra/monitoring/init-readonly-role.sql

SELECT set_config('gemtrade.grafana_pg_password', :'grafana_pg_password', false);

DO $$
DECLARE
  pw text := current_setting('gemtrade.grafana_pg_password', true);
BEGIN
  IF pw IS NULL OR btrim(pw) = '' THEN
    RAISE EXCEPTION 'grafana_pg_password must be set via -v grafana_pg_password=...';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gemtrade_ro') THEN
    EXECUTE format('CREATE ROLE gemtrade_ro LOGIN PASSWORD %L', pw);
  ELSE
    EXECUTE format('ALTER ROLE gemtrade_ro WITH LOGIN PASSWORD %L', pw);
  END IF;
END
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM gemtrade_ro;
GRANT USAGE ON SCHEMA public TO gemtrade_ro;
GRANT SELECT ON
  public.ohlcv_1d,
  public.indicators_daily,
  public.portfolio_nav_daily,
  public.job_runs,
  public.news_sources
TO gemtrade_ro;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'gold') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA gold FROM gemtrade_ro;
    GRANT USAGE ON SCHEMA gold TO gemtrade_ro;
    IF to_regclass('gold.screener_snapshot') IS NOT NULL THEN
      GRANT SELECT ON gold.screener_snapshot TO gemtrade_ro;
    END IF;
  END IF;
END
$$;
