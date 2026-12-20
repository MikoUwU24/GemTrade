"""Dagster code location: `dagster dev -m gemtrade_data.orchestration.definitions`.

No daily partitions: refresh-daily reconciles the whole market as of the run time rather than
processing one date, and backfills stay on the `ingest-daily` CLI.
"""

from dagster import (
    AssetSelection,
    Definitions,
    EnvVar,
    ScheduleDefinition,
    define_asset_job,
)

from gemtrade_data.orchestration.assets import (
    ACCOUNT_ASSETS,
    CORPORATE_ASSETS,
    CORPORATE_GROUP,
    EOD_ASSETS,
    EOD_GROUP,
    FUNDAMENTALS_ASSETS,
    FUNDAMENTALS_GROUP,
    INTERNATIONAL_ASSETS,
    NEWS_ASSETS,
    PREOPEN_ASSETS,
    PREOPEN_GROUP,
    SCREENER_ASSETS,
    SCREENER_GROUP,
    eu_ohlcv_1d,
    eu_season_standings,
    international_portfolio_nav,
    news_items,
    news_retention,
    trading_calendar_international,
    trading_calendar_us,
    trading_eu_corporate_actions,
    trading_tse_corporate_actions,
    trading_us_corporate_actions,
    tse_ohlcv_1d,
    tse_season_standings,
    us_ohlcv_1d,
    us_season_standings,
)
from gemtrade_data.orchestration.checks import EOD_CHECKS, INTERNATIONAL_CHECKS
from gemtrade_data.orchestration.resources import GemtradeResource

ASSETS = [
    *EOD_ASSETS,
    *PREOPEN_ASSETS,
    *CORPORATE_ASSETS,
    *FUNDAMENTALS_ASSETS,
    *SCREENER_ASSETS,
    *NEWS_ASSETS,
    *INTERNATIONAL_ASSETS,
    *ACCOUNT_ASSETS,
]
CHECKS = [*EOD_CHECKS, *INTERNATIONAL_CHECKS]

nightly_eod = define_asset_job("nightly_eod", selection=AssetSelection.groups(EOD_GROUP))

# 16:00 VN: refresh-daily only stores the run date's bar after the 15:30 close.
nightly_eod_schedule = ScheduleDefinition(
    name="nightly_eod_schedule",
    job=nightly_eod,
    cron_schedule="0 16 * * 1-5",
    execution_timezone="Asia/Ho_Chi_Minh",
)

preopen_reference = define_asset_job(
    "preopen_reference", selection=AssetSelection.groups(PREOPEN_GROUP)
)

# secdef is limited to 1,000 requests/h and takes one symbol per request: ~2,020 symbols
# need three hourly windows, so 06:00 is the latest start that finishes before 08:45.
preopen_reference_schedule = ScheduleDefinition(
    name="preopen_reference_schedule",
    job=preopen_reference,
    cron_schedule="0 6 * * 1-5",
    execution_timezone="Asia/Ho_Chi_Minh",
)

# Not "corporate_actions_sync": a job may not share its name with an asset.
corporate_actions_job = define_asset_job(
    "corporate_actions", selection=AssetSelection.groups(CORPORATE_GROUP)
)

corporate_actions_sync_schedule = ScheduleDefinition(
    name="corporate_actions_sync_schedule",
    job=corporate_actions_job,
    cron_schedule="30 5 * * 1-5",
    execution_timezone="Asia/Ho_Chi_Minh",
)

financials_sync = define_asset_job(
    "financials_sync", selection=AssetSelection.groups(FUNDAMENTALS_GROUP)
)

# 19:00 VN: runs after nightly_eod (16:00) and clear of the 05:30/06:00 preopen window.
financials_sync_schedule = ScheduleDefinition(
    name="financials_sync_schedule",
    job=financials_sync,
    cron_schedule="0 19 * * *",
    execution_timezone="Asia/Ho_Chi_Minh",
)

screener_build = define_asset_job("screener_build", selection=AssetSelection.groups(SCREENER_GROUP))

# 20:30 VN Mon-Fri: after nightly_eod (16:00) and after the 19:00 financials sync is under way.
screener_build_schedule = ScheduleDefinition(
    name="screener_build_schedule",
    job=screener_build,
    cron_schedule="30 20 * * 1-5",
    execution_timezone="Asia/Ho_Chi_Minh",
)

news_fetch = define_asset_job("news_fetch", selection=AssetSelection.assets(news_items))

# F-29 BR-151: every 15 minutes, all day (sources publish outside market hours too).
news_fetch_schedule = ScheduleDefinition(
    name="news_fetch_schedule",
    job=news_fetch,
    cron_schedule="*/15 * * * *",
    execution_timezone="Asia/Ho_Chi_Minh",
)

news_purge = define_asset_job("news_purge", selection=AssetSelection.assets(news_retention))

# 03:00 VN: quiet hour, clear of the fetch schedule's heavy windows and the 05:30 preopen jobs.
news_purge_schedule = ScheduleDefinition(
    name="news_purge_schedule",
    job=news_purge,
    cron_schedule="0 3 * * *",
    execution_timezone="Asia/Ho_Chi_Minh",
)

us_calendar_sync = define_asset_job(
    "us_calendar_sync", selection=AssetSelection.assets(trading_calendar_us)
)

# Day 1 at 01:00 UTC: refreshes US (XNYS) trading calendar & early-close schedule (F-31, BR-177).
us_calendar_sync_schedule = ScheduleDefinition(
    name="us_calendar_sync_schedule",
    job=us_calendar_sync,
    cron_schedule="0 1 1 * *",
    execution_timezone="UTC",
)

international_calendar_sync = define_asset_job(
    "international_calendar_sync",
    selection=AssetSelection.assets(trading_calendar_international),
)

# Day 1 at 01:10 UTC, after the US run: XETRA, LSE, Paris and TSE calendars (F-31, BR-177).
international_calendar_sync_schedule = ScheduleDefinition(
    name="international_calendar_sync_schedule",
    job=international_calendar_sync,
    cron_schedule="10 1 1 * *",
    execution_timezone="UTC",
)

us_daily_sync = define_asset_job(
    "us_daily_sync",
    selection=AssetSelection.assets(
        us_ohlcv_1d,
        trading_us_corporate_actions,
        international_portfolio_nav,
        us_season_standings,
    ),
)

# 00:30 UTC daily: after US regular close (20:00/21:00 UTC), syncs daily bars, ^GSPC, 15m backfill,
# then applies that session's US corporate actions and only then writes the international NAV row
# for the UTC day (BR-198, I1). The chain is one job so a failed apply skips the NAV.
us_daily_sync_schedule = ScheduleDefinition(
    name="us_daily_sync_schedule",
    job=us_daily_sync,
    cron_schedule="30 0 * * *",
    execution_timezone="UTC",
)

eu_daily_sync = define_asset_job(
    "eu_daily_sync",
    selection=AssetSelection.assets(
        eu_ohlcv_1d,
        trading_eu_corporate_actions,
        international_portfolio_nav,
        eu_season_standings,
    ),
)

# 17:30 UTC Mon-Fri: after the XETRA/LSE/Paris close (16:30 UTC in winter, 15:30 in summer).
eu_daily_sync_schedule = ScheduleDefinition(
    name="eu_daily_sync_schedule",
    job=eu_daily_sync,
    cron_schedule="30 17 * * 1-5",
    execution_timezone="UTC",
)

tse_daily_sync = define_asset_job(
    "tse_daily_sync",
    selection=AssetSelection.assets(
        tse_ohlcv_1d,
        trading_tse_corporate_actions,
        international_portfolio_nav,
        tse_season_standings,
    ),
)

# 07:30 UTC Mon-Fri: one hour after the TSE close (15:30 JST = 06:30 UTC; Japan has no DST).
tse_daily_sync_schedule = ScheduleDefinition(
    name="tse_daily_sync_schedule",
    job=tse_daily_sync,
    cron_schedule="30 7 * * 1-5",
    execution_timezone="UTC",
)

# Manual rerun of the NAV only; the nightly run is part of `us_daily_sync`.
account_purge = define_asset_job("account_purge", selection=AssetSelection.assets(*ACCOUNT_ASSETS))

# BR-05: every day, weekends and holidays included, so an account is gone within 7 days + 1 day.
# 03:30 VN follows news_purge and stays clear of the 05:30 preopen jobs.
account_purge_schedule = ScheduleDefinition(
    name="account_purge_schedule",
    job=account_purge,
    cron_schedule="30 3 * * *",
    execution_timezone="Asia/Ho_Chi_Minh",
)

international_nav_sync = define_asset_job(
    "international_nav_sync", selection=AssetSelection.assets(international_portfolio_nav)
)

defs = Definitions(
    assets=ASSETS,
    asset_checks=CHECKS,
    jobs=[
        nightly_eod,
        preopen_reference,
        corporate_actions_job,
        financials_sync,
        screener_build,
        news_fetch,
        news_purge,
        us_calendar_sync,
        international_calendar_sync,
        us_daily_sync,
        eu_daily_sync,
        tse_daily_sync,
        international_nav_sync,
        account_purge,
    ],
    schedules=[
        nightly_eod_schedule,
        preopen_reference_schedule,
        corporate_actions_sync_schedule,
        financials_sync_schedule,
        screener_build_schedule,
        news_fetch_schedule,
        news_purge_schedule,
        us_calendar_sync_schedule,
        international_calendar_sync_schedule,
        us_daily_sync_schedule,
        eu_daily_sync_schedule,
        tse_daily_sync_schedule,
        account_purge_schedule,
    ],
    resources={
        "gemtrade": GemtradeResource(
            database_url=EnvVar("DATABASE_URL"),
            trading_jobs_url=EnvVar("TRADING_JOBS_URL"),
        )
    },
)
