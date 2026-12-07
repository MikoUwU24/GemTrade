-- Test fixture DDL for apps/api performance tests.
-- Must stay in sync (column names, types, and ordinal order) with
-- data/dbt/models/gold/benchmark_daily.sql; verified by
-- data/tests/test_benchmark_daily.py::test_api_fixture_matches_model.
CREATE TABLE gold.benchmark_daily (
    symbol text,
    date date,
    close numeric
);
