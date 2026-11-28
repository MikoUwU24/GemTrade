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
    EOD_ASSETS,
    EOD_GROUP,
    PREOPEN_ASSETS,
    PREOPEN_GROUP,
)
from gemtrade_data.orchestration.checks import EOD_CHECKS
from gemtrade_data.orchestration.resources import GemtradeResource

ASSETS = [*EOD_ASSETS, *PREOPEN_ASSETS]
CHECKS = EOD_CHECKS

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

defs = Definitions(
    assets=ASSETS,
    asset_checks=CHECKS,
    jobs=[nightly_eod, preopen_reference],
    schedules=[nightly_eod_schedule, preopen_reference_schedule],
    resources={
        "gemtrade": GemtradeResource(
            database_url=EnvVar("DATABASE_URL"),
            trading_jobs_url=EnvVar("TRADING_JOBS_URL"),
        )
    },
)
