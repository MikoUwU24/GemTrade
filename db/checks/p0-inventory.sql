-- Sprint 1 (P0) inventory. Read-only.
-- Run: docker exec -i gemtrade-postgres-1 psql -U gemtrade -d gemtrade < db/checks/p0-inventory.sql

\echo '== 1. Instruments by kind and exchange (expect ~1,544: HOSE ~412, HNX ~299, UPCOM ~808, ETF ~21, 4 indices)'
select kind, exchange, count(*) from instruments group by 1, 2 order by 1, 2;

\echo '== 2. Trading calendar (expect ~245-250 trading days per full year)'
select extract(year from date)::int as year, count(*) filter (where is_trading_day) as trading_days
from trading_calendar group by 1 order by 1;

\echo '== 3. Daily bars (expect > 500,000 rows from 2024)'
select count(*) as bars, count(distinct symbol) as symbols, min(date), max(date) from ohlcv_1d;

\echo '== 4. Non-index instruments without any bar (suspended / no trades; should be a small share)'
select exchange, count(*) from instruments i
where kind <> 'index' and not exists (select 1 from ohlcv_1d o where o.symbol = i.symbol)
group by 1 order by 1;

\echo '== 5. Last 3 sessions for FPT and VNINDEX (compare with the public price board; VND, index x100)'
select symbol, date, open, high, low, close, volume from (
  select *, row_number() over (partition by symbol order by date desc) as rn
  from ohlcv_1d where symbol in ('FPT', 'VNINDEX')
) last_bars where rn <= 3 order by symbol, date desc;

\echo '== 6. Quality violations (all must be 0)'
select count(*) filter (where low > least(open, close) or high < greatest(open, close)) as ohlc_order,
       count(*) filter (where open <= 0 or high <= 0 or low <= 0 or close <= 0) as non_positive,
       count(*) filter (where volume < 0) as negative_volume
from ohlcv_1d;

\echo '== 7. Bars on non-trading days (must be 0)'
select count(*) from ohlcv_1d o join trading_calendar c using (date) where not c.is_trading_day;

\echo '== 8. Latest job runs'
select id, job, partition, status, rows, detail, finished_at - started_at as took
from job_runs order by id desc limit 8;

\echo '== 9. Hypertable chunks and compression'
select hypertable_name, num_chunks, compression_enabled from timescaledb_information.hypertables;
