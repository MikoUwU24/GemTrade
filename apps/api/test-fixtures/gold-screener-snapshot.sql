-- Test fixture DDL for apps/api screener tests.
-- Must stay in sync (column names, types, and ordinal order) with
-- data/dbt/models/gold/screener_snapshot.sql and
-- data/dbt/models/gold/screener_snapshot_history.sql; verified by
-- data/tests/test_screener_snapshot.py::test_api_fixture_matches_model.
CREATE TABLE gold.screener_snapshot (
    as_of date,
    symbol text,
    exchange text,
    kind text,
    company_type text,
    industry text,
    price_date date,
    price numeric,
    volume bigint,
    issue_shares bigint,
    market_cap numeric,
    latest_fiscal_year smallint,
    latest_fiscal_quarter smallint,
    net_income_ttm numeric,
    revenue_ttm numeric,
    eps_ttm numeric,
    equity numeric,
    total_assets numeric,
    pe numeric,
    pb numeric,
    roe numeric,
    roa numeric,
    net_margin numeric,
    gross_margin numeric,
    revenue_growth_yoy numeric,
    profit_growth_yoy numeric,
    rsi14 double precision,
    sma20 double precision,
    sma50 double precision,
    sma200 double precision,
    bb_upper double precision,
    bb_lower double precision,
    above_sma200 boolean,
    golden_cross_5d boolean,
    macd_cross_up boolean,
    vol_ratio_20d double precision,
    close_5d_ago numeric,
    close_21d_ago numeric,
    close_63d_ago numeric,
    high_52w numeric,
    low_52w numeric,
    avg_traded_value_20d numeric,
    macd_cross_up_age smallint,
    macd_cross_down_age smallint,
    dividend_ttm_per_share numeric,
    built_at timestamptz
);

CREATE TABLE gold.screener_snapshot_history (
    LIKE gold.screener_snapshot
);
