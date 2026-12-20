from collections.abc import Callable
from datetime import UTC, date
from functools import partial
from zoneinfo import ZoneInfo

import httpx
import psycopg
from dagster import (
    AssetExecutionContext,
    Failure,
    IntMetadataValue,
    JsonMetadataValue,
    MetadataValue,
    ResourceParam,
    TextMetadataValue,
    asset,
)

from gemtrade_data.adapters.vietcap_financials import VietcapFinancials
from gemtrade_data.bronze import BronzeWriter
from gemtrade_data.db.job_runs import JobOutcome, run_job
from gemtrade_data.international.alpaca_stream import US_TZ
from gemtrade_data.international.yahoo_client import YahooClient
from gemtrade_data.jobs.calendar_markets import (
    US_CALENDAR_JOB_NAME,
    default_market_calendar_window,
    default_us_calendar_window,
    sync_market_calendar,
    sync_us_calendar,
)
from gemtrade_data.jobs.corporate_actions_postcheck import postcheck_corporate_actions
from gemtrade_data.jobs.corporate_actions_sync import sync_corporate_actions
from gemtrade_data.jobs.derivatives_catalog import seed_derivatives, seed_groups
from gemtrade_data.jobs.entrypoints import (
    alert_housekeeping,
    compute_indicators,
    evaluate_alerts_1d,
    rebuild_calendar,
    refresh_market,
    seed_instruments,
)
from gemtrade_data.jobs.entrypoints import (
    futures_daily_bars as run_futures_daily_bars,
)
from gemtrade_data.jobs.financials_sync import (
    DEFAULT_MAX_SYMBOLS,
    SyncOptions,
    open_ssi_shares_lookup,
    sync_financials,
)
from gemtrade_data.jobs.financials_sync import (
    JOB_NAME as FINANCIALS_JOB_NAME,
)
from gemtrade_data.jobs.foreign_flows import JOB_NAME as FOREIGN_JOB_NAME
from gemtrade_data.jobs.foreign_flows import sync_foreign_flows
from gemtrade_data.jobs.gold_parquet import export_gold_parquet
from gemtrade_data.jobs.ingest_daily import VN_TIMEZONE
from gemtrade_data.jobs.international_daily import (
    EU_MARKETS,
    TSE_MARKETS,
    international_daily_job_name,
    sync_international_daily,
)
from gemtrade_data.jobs.international_nav import compute_international_nav
from gemtrade_data.jobs.news_fetch import JOB_NAME as NEWS_FETCH_JOB_NAME
from gemtrade_data.jobs.news_fetch import fetch_news
from gemtrade_data.jobs.news_retention import JOB_NAME as NEWS_RETENTION_JOB_NAME
from gemtrade_data.jobs.news_retention import purge_news
from gemtrade_data.jobs.portfolio_nav import compute_portfolio_nav
from gemtrade_data.jobs.refresh_daily import RAW_CAPTURE_AFTER
from gemtrade_data.jobs.screener_build import JOB_NAME as SCREENER_JOB_NAME
from gemtrade_data.jobs.screener_build import build_screener
from gemtrade_data.jobs.season_nav import run_market_seasons
from gemtrade_data.jobs.season_standings import compute_season_standings
from gemtrade_data.jobs.seed_reference import seed_reference
from gemtrade_data.jobs.us_daily import (
    US_DAILY_JOB_NAME,
    build_optional_alpaca_client,
    sync_us_daily,
)
from gemtrade_data.jobs.volume_profile import JOB_NAME as VOLUME_PROFILE_JOB_NAME
from gemtrade_data.jobs.volume_profile import compute_volume_profiles
from gemtrade_data.orchestration.resources import EodServices
from gemtrade_data.orchestration.trading_jobs import TradingJobsError, job_outcome

TOKYO_TZ = ZoneInfo("Asia/Tokyo")
EOD_GROUP = "eod"
PREOPEN_GROUP = "preopen"
CORPORATE_GROUP = "corporate"
FUNDAMENTALS_GROUP = "fundamentals"
SCREENER_GROUP = "screener"
NEWS_GROUP = "news"
INTERNATIONAL_GROUP = "international"
ACCOUNTS_GROUP = "accounts"
US_CALENDAR_METADATA_KEYS = ("market", "start", "end", "trading_days")
US_DAILY_METADATA_KEYS = (
    "symbols_ok",
    "symbols_failed",
    "delayed_bars_written",
    "delayed_status",
)
NEWS_METADATA_KEYS = ("sources", "inserted", "failed", "alerting")
VOLUME_PROFILE_METADATA_KEYS = ("sessions", "symbols")
REFERENCE_METADATA_KEYS = ("candidates", "requests", "failed")
DERIVATIVES_METADATA_KEYS = ("warrants", "futures", "delisted", "expired")
GROUPS_METADATA_KEYS = ("vn30", "cw_groups", "cw_members")
REFRESH_METADATA_KEYS = ("symbols_failed", "adjusted", "raw_captured")
FUTURES_DAILY_METADATA_KEYS = ("contracts", "without_bars")
ALERTS_1D_METADATA_KEYS = ("alerts", "fired", "skipped_missing_bar")
ALERTS_HOUSEKEEPING_METADATA_KEYS = ("expired", "inactive", "notifications")
PORTFOLIO_NAV_METADATA_KEYS = ("accounts", "missingPrices")
SEASON_STANDINGS_METADATA_KEYS = ("seasons", "entries", "ranked")
GOLD_PARQUET_METADATA_KEYS = ("years", "files")
FINANCIALS_METADATA_KEYS = (
    "symbols_ok",
    "symbols_empty",
    "symbols_failed",
    "ssi_cross_check",
    "share_mismatches",
)
SCREENER_METADATA_KEYS = ("as_of", "failed_nodes")

Gemtrade = ResourceParam[EodServices]
MetadataEntry = IntMetadataValue | JsonMetadataValue | TextMetadataValue


def _raise_if_failed(job: str, outcome: JobOutcome) -> JobOutcome:
    if outcome.status == "failed":
        raise Failure(
            description=f"{job} failed for every item; see job_runs.detail for the failures",
            metadata=outcome_metadata(outcome, tuple(outcome.detail)),
        )
    return outcome


def run_recorded(
    conn: psycopg.Connection, job: str, partition: str, work: Callable[[], JobOutcome]
) -> JobOutcome:
    """Record the run in `job_runs` like the CLI, and turn a failed run into a Dagster Failure.

    `partial` is a success here: the healthy symbols are valid, so downstream must still run.
    """
    try:
        outcome = run_job(conn, job, partition, work)
    except Exception as exc:
        raise Failure(
            description=f"{job} raised {exc!r}; see job_runs for the recorded failure",
        ) from exc
    return _raise_if_failed(job, outcome)


def to_metadata_value(value: object) -> MetadataEntry:
    """Job detail is JSON (it is stored as jsonb in job_runs), so these cases cover it."""
    if isinstance(value, bool):
        return MetadataValue.text(str(value).lower())
    if isinstance(value, int):
        return MetadataValue.int(value)
    if isinstance(value, list | dict):
        return MetadataValue.json(value)
    return MetadataValue.text(str(value))


def outcome_metadata(
    outcome: JobOutcome, detail_keys: tuple[str, ...] = ()
) -> dict[str, MetadataEntry]:
    return {
        "rows": MetadataValue.int(outcome.rows),
        "status": MetadataValue.text(outcome.status),
        **{key: to_metadata_value(outcome.detail[key]) for key in detail_keys},
    }


@asset(group_name=EOD_GROUP)
def instruments(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    source = gemtrade.source()
    with gemtrade.connect() as conn:
        outcome = run_recorded(
            conn, "seed_instruments", "all", lambda: seed_instruments(conn, source)
        )
    context.add_output_metadata(outcome_metadata(outcome))


@asset(group_name=EOD_GROUP, deps=[instruments])
def derivatives_catalog(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """CW and VN30 futures catalog, plus expiry; cw_details come only from the manual CSV CLI."""
    catalog = gemtrade.catalog()
    today = gemtrade.now().date()
    with gemtrade.connect() as conn:
        outcome = run_recorded(
            conn,
            "seed_derivatives",
            "all",
            lambda: seed_derivatives(conn, catalog, today=today),
        )
    context.add_output_metadata(outcome_metadata(outcome, DERIVATIVES_METADATA_KEYS))


@asset(group_name=EOD_GROUP, deps=[instruments, derivatives_catalog])
def instrument_groups(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    catalog = gemtrade.catalog()
    with gemtrade.connect() as conn:
        outcome = run_recorded(conn, "seed_groups", "all", lambda: seed_groups(conn, catalog))
    context.add_output_metadata(outcome_metadata(outcome, GROUPS_METADATA_KEYS))


@asset(group_name=EOD_GROUP, deps=[instruments])
def ohlcv_1d(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    source = gemtrade.source()
    settings = gemtrade.settings()
    run_date = gemtrade.now().date().isoformat()
    with gemtrade.connect() as conn:
        outcome = run_recorded(
            conn,
            "refresh_daily",
            run_date,
            lambda: refresh_market(
                conn, source, settings, run_id=context.run.run_id, now=gemtrade.now
            ),
        )
    context.add_output_metadata(outcome_metadata(outcome, REFRESH_METADATA_KEYS))


@asset(group_name=EOD_GROUP, deps=[ohlcv_1d])
def trading_calendar(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    source = gemtrade.source()
    end = gemtrade.now().date()
    start = date(end.year, 1, 1)
    with gemtrade.connect() as conn:
        outcome = run_recorded(
            conn,
            "build_calendar",
            f"{start}..{end}",
            lambda: rebuild_calendar(conn, source, start=start, end=end),
        )
    context.add_output_metadata(outcome_metadata(outcome))


@asset(group_name=EOD_GROUP, deps=[ohlcv_1d, trading_calendar])
def futures_daily_bars(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    trading_date = gemtrade.now().date()
    with gemtrade.connect() as conn:
        outcome = run_recorded(
            conn,
            "futures_daily_bars",
            trading_date.isoformat(),
            lambda: run_futures_daily_bars(conn, trading_date=trading_date),
        )
    context.add_output_metadata(outcome_metadata(outcome, FUTURES_DAILY_METADATA_KEYS))


@asset(group_name=EOD_GROUP, deps=[ohlcv_1d, futures_daily_bars])
def indicators_daily(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    with gemtrade.connect() as conn:
        outcome = run_recorded(conn, "compute_indicators", "all", lambda: compute_indicators(conn))
    context.add_output_metadata(outcome_metadata(outcome))


@asset(group_name=EOD_GROUP, deps=[indicators_daily])
def gold_parquet(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    settings = gemtrade.settings()
    trading_date = gemtrade.now().date()
    with gemtrade.connect() as conn:
        outcome = run_recorded(
            conn,
            "gold_parquet",
            trading_date.isoformat(),
            lambda: export_gold_parquet(conn, settings),
        )
    context.add_output_metadata(outcome_metadata(outcome, GOLD_PARQUET_METADATA_KEYS))


@asset(group_name=EOD_GROUP, deps=[indicators_daily, futures_daily_bars])
def alerts_1d(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    now = gemtrade.now()
    trading_date = now.date()
    with gemtrade.connect() as conn:
        outcome = run_recorded(
            conn,
            "alerts_1d",
            trading_date.isoformat(),
            lambda: evaluate_alerts_1d(
                conn,
                trading_date=trading_date,
                now=now,
                publish=gemtrade.publish_notification,
            ),
        )
    context.add_output_metadata(outcome_metadata(outcome, ALERTS_1D_METADATA_KEYS))


def _run_trading_job(context: AssetExecutionContext, gemtrade: EodServices, job_name: str) -> None:
    _run_trading_job_for(context, gemtrade, job_name, gemtrade.now().date())


def _run_trading_job_for(
    context: AssetExecutionContext, gemtrade: EodServices, job_name: str, trading_date: date
) -> None:
    recorded_name = f"trading_{job_name.replace('-', '_')}"
    try:
        jobs = gemtrade.trading_jobs()
        with gemtrade.connect() as conn:
            outcome = run_recorded(
                conn,
                recorded_name,
                trading_date.isoformat(),
                lambda: job_outcome(jobs.run(job_name, trading_date)),
            )
    except TradingJobsError as exc:
        raise Failure(description=str(exc)) from exc
    context.add_output_metadata(outcome_metadata(outcome))


@asset(group_name=EOD_GROUP, deps=[ohlcv_1d])
def foreign_flows_daily(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    now = gemtrade.now().astimezone(VN_TIMEZONE)
    with gemtrade.connect() as conn:

        def sync() -> JobOutcome:
            if now.time() < RAW_CAPTURE_AFTER:
                return JobOutcome(0, "success", {"skipped": "before_close"})
            return sync_foreign_flows(conn, fetch=gemtrade.foreign_fetch(), day=now.date())

        outcome = run_recorded(conn, FOREIGN_JOB_NAME, now.date().isoformat(), sync)
    context.add_output_metadata(outcome_metadata(outcome, tuple(outcome.detail)))


@asset(group_name=EOD_GROUP, deps=[ohlcv_1d])
def corporate_actions_postcheck(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    today = gemtrade.now().date()
    with gemtrade.connect() as conn:
        outcome = run_recorded(
            conn,
            "corporate_actions_postcheck",
            today.isoformat(),
            lambda: postcheck_corporate_actions(conn, today=today),
        )
    context.add_output_metadata(outcome_metadata(outcome))


@asset(group_name=EOD_GROUP, deps=[futures_daily_bars])
def trading_mark_to_market(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    _run_trading_job(context, gemtrade, "mark-to-market")


@asset(group_name=EOD_GROUP, deps=[trading_mark_to_market])
def trading_ledger_reconcile(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    _run_trading_job(context, gemtrade, "reconcile-ledger")


@asset(group_name=EOD_GROUP, deps=[trading_ledger_reconcile])
def trading_conditional_expiry(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """Expire conditional orders past their 30th session and cancel orphaned exits (BR-137)."""
    _run_trading_job(context, gemtrade, "expire-conditional-orders")


@asset(group_name=EOD_GROUP, deps=[trading_calendar, trading_ledger_reconcile])
def trading_calendar_reminders(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """Remind holders of ex-dates and CW last trading days on the next session (BR-129)."""
    _run_trading_job(context, gemtrade, "calendar-reminders")


@asset(group_name=EOD_GROUP, deps=[trading_ledger_reconcile])
def portfolio_nav(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    trading_date = gemtrade.now().date()
    with gemtrade.connect() as conn:
        outcome = run_recorded(
            conn,
            "portfolio_nav",
            trading_date.isoformat(),
            lambda: compute_portfolio_nav(conn, trading_date),
        )
    context.add_output_metadata(outcome_metadata(outcome, PORTFOLIO_NAV_METADATA_KEYS))


@asset(group_name=EOD_GROUP, deps=[portfolio_nav])
def season_standings(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    trading_date = gemtrade.now().date()
    with gemtrade.connect() as conn:
        outcome = run_recorded(
            conn,
            "season_standings",
            trading_date.isoformat(),
            lambda: compute_season_standings(conn, trading_date),
        )
    context.add_output_metadata(outcome_metadata(outcome, SEASON_STANDINGS_METADATA_KEYS))


@asset(group_name=EOD_GROUP, deps=[ohlcv_1d])
def volume_profiles(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """F-22 volume spike baseline from the previous 20 sessions of ohlcv_1m (S12 R8)."""
    trading_date = gemtrade.now().date()
    with gemtrade.connect() as conn:
        outcome = run_recorded(
            conn,
            VOLUME_PROFILE_JOB_NAME,
            trading_date.isoformat(),
            lambda: compute_volume_profiles(conn, trading_date),
        )
    context.add_output_metadata(outcome_metadata(outcome, VOLUME_PROFILE_METADATA_KEYS))


EOD_ASSETS = [
    instruments,
    derivatives_catalog,
    instrument_groups,
    ohlcv_1d,
    trading_calendar,
    futures_daily_bars,
    indicators_daily,
    gold_parquet,
    alerts_1d,
    corporate_actions_postcheck,
    foreign_flows_daily,
    trading_mark_to_market,
    trading_ledger_reconcile,
    trading_conditional_expiry,
    trading_calendar_reminders,
    portfolio_nav,
    season_standings,
    volume_profiles,
]


@asset(group_name=NEWS_GROUP)
def news_items(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """F-29: every enabled RSS source; a failing source does not fail the asset (BR-166)."""
    now = gemtrade.now()
    with gemtrade.connect() as conn, httpx.Client() as client:
        outcome = run_recorded(
            conn,
            NEWS_FETCH_JOB_NAME,
            now.isoformat(timespec="minutes"),
            lambda: fetch_news(conn, client=client, now=now),
        )
    context.add_output_metadata(outcome_metadata(outcome, NEWS_METADATA_KEYS))


@asset(group_name=NEWS_GROUP)
def news_retention(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """F-29 BR-152: delete news older than 90 days."""
    now = gemtrade.now()
    with gemtrade.connect() as conn:
        outcome = run_recorded(
            conn, NEWS_RETENTION_JOB_NAME, now.date().isoformat(), lambda: purge_news(conn, now=now)
        )
    context.add_output_metadata(outcome_metadata(outcome))


NEWS_ASSETS = [news_items, news_retention]


@asset(group_name=ACCOUNTS_GROUP)
def deleted_users_purge(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """BR-05: hard-delete accounts soft-deleted 7+ days ago (worker `purge-deleted-users`)."""
    _run_trading_job(context, gemtrade, "purge-deleted-users")


ACCOUNT_ASSETS = [deleted_users_purge]


@asset(group_name=CORPORATE_GROUP)
def corporate_actions_sync(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    today = gemtrade.now().date()
    sources = gemtrade.corporate_sources()
    with gemtrade.connect() as conn:
        outcome = run_recorded(
            conn,
            "corporate_actions_sync",
            today.isoformat(),
            lambda: sync_corporate_actions(conn, sources, today=today),
        )
    context.add_output_metadata(outcome_metadata(outcome))


CORPORATE_ASSETS = [corporate_actions_sync]


@asset(group_name=PREOPEN_GROUP)
def reference_prices(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """Today's ref/ceil/floor from DNSE security_definition; paced by the secdef quota."""
    secdefs = gemtrade.secdefs()
    today = gemtrade.now().date()
    with gemtrade.connect() as conn:
        outcome = run_recorded(
            conn,
            "seed_reference",
            today.isoformat(),
            lambda: seed_reference(conn, secdefs, trading_date=today),
        )
    context.add_output_metadata(outcome_metadata(outcome, REFERENCE_METADATA_KEYS))


@asset(group_name=PREOPEN_GROUP)
def trading_settle_t2(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    _run_trading_job(context, gemtrade, "settle-t2")


@asset(group_name=PREOPEN_GROUP, deps=[trading_settle_t2])
def trading_corporate_actions(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    _run_trading_job(context, gemtrade, "apply-corporate-actions")


@asset(group_name=PREOPEN_GROUP, deps=[trading_corporate_actions])
def trading_instrument_expiry(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    _run_trading_job(context, gemtrade, "expire-instruments")


@asset(group_name=PREOPEN_GROUP, deps=[trading_instrument_expiry])
def alerts_housekeeping(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    now = gemtrade.now()
    with gemtrade.connect() as conn:
        outcome = run_recorded(
            conn,
            "alerts_housekeeping",
            now.date().isoformat(),
            lambda: alert_housekeeping(
                conn,
                now=now,
                publish=gemtrade.publish_alert_changed,
                publish_notification=gemtrade.publish_notification,
            ),
        )
    context.add_output_metadata(outcome_metadata(outcome, ALERTS_HOUSEKEEPING_METADATA_KEYS))


PREOPEN_ASSETS = [
    reference_prices,
    trading_settle_t2,
    trading_corporate_actions,
    trading_instrument_expiry,
    alerts_housekeeping,
]


@asset(group_name=FUNDAMENTALS_GROUP)
def financial_statements(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """Nightly Vietcap financial statements and company profiles (budgeted to 250 symbols/run)."""
    settings = gemtrade.settings()
    bronze = BronzeWriter(settings.bronze_uri, settings.storage_options())
    with (
        gemtrade.connect() as conn,
        httpx.Client(timeout=30.0) as http_client,
        open_ssi_shares_lookup(settings) as ssi_shares,
    ):
        source = VietcapFinancials(http_client)
        try:
            outcome = sync_financials(
                conn,
                source,
                bronze,
                SyncOptions(
                    max_symbols=DEFAULT_MAX_SYMBOLS,
                    run_id=context.run.run_id,
                    now=gemtrade.now,
                    ssi_shares=ssi_shares,
                ),
            )
        except Exception as exc:
            raise Failure(
                description=(
                    f"{FINANCIALS_JOB_NAME} raised {exc!r}; see job_runs for the recorded failure"
                ),
            ) from exc
    outcome = _raise_if_failed(FINANCIALS_JOB_NAME, outcome)
    context.add_output_metadata(outcome_metadata(outcome, FINANCIALS_METADATA_KEYS))


FUNDAMENTALS_ASSETS = [financial_statements]


@asset(group_name=SCREENER_GROUP)
def screener_snapshot(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """Build gold.screener_snapshot and append daily history via dbt."""
    settings = gemtrade.settings()
    try:
        outcome = build_screener(settings)
    except Exception as exc:
        raise Failure(
            description=(
                f"{SCREENER_JOB_NAME} raised {exc!r}; see job_runs for the recorded failure"
            ),
        ) from exc
    outcome = _raise_if_failed(SCREENER_JOB_NAME, outcome)
    context.add_output_metadata(outcome_metadata(outcome, SCREENER_METADATA_KEYS))


def _latest_screener_as_of(conn: psycopg.Connection, fallback: date) -> date:
    try:
        row = conn.execute("SELECT max(as_of) FROM gold.screener_snapshot_history").fetchone()
    except psycopg.errors.UndefinedTable:
        conn.rollback()
        return fallback
    if row is not None and isinstance(row[0], date):
        return row[0]
    return fallback


@asset(group_name=SCREENER_GROUP, deps=[screener_snapshot])
def screen_diff(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """Compare latest two screener snapshots and emit screen_changed notifications."""
    fallback_date = gemtrade.now().date()
    try:
        jobs = gemtrade.trading_jobs()
        with gemtrade.connect() as conn:
            as_of = _latest_screener_as_of(conn, fallback_date)
            outcome = run_recorded(
                conn,
                "screen_diff",
                as_of.isoformat(),
                lambda: job_outcome(jobs.run("screen-diff", as_of)),
            )
    except TradingJobsError as exc:
        raise Failure(description=str(exc)) from exc
    context.add_output_metadata(outcome_metadata(outcome))


SCREENER_ASSETS = [screener_snapshot, screen_diff]


@asset(group_name=INTERNATIONAL_GROUP)
def trading_calendar_us(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """US (XNYS) trading calendar from exchange_calendars, including early closes (F-31, BR-177)."""
    today = gemtrade.now().astimezone(UTC).date()
    start, end = default_us_calendar_window(today)
    with gemtrade.connect() as conn:
        outcome = run_recorded(
            conn,
            US_CALENDAR_JOB_NAME,
            f"{start}..{end}",
            lambda: sync_us_calendar(conn, start=start, end=end),
        )
    context.add_output_metadata(outcome_metadata(outcome, US_CALENDAR_METADATA_KEYS))


EU_JP_CALENDAR_MARKETS = ("xetra", "lse", "paris", "tse")


@asset(group_name=INTERNATIONAL_GROUP)
def trading_calendar_international(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """XETRA, LSE, Euronext Paris and TSE calendars with early closes and the TSE lunch break."""
    today = gemtrade.now().astimezone(UTC).date()
    written: dict[str, int] = {}
    with gemtrade.connect() as conn:
        for market in EU_JP_CALENDAR_MARKETS:
            start, end = default_market_calendar_window(market, today)
            outcome = run_recorded(
                conn,
                f"build_calendar_{market}",
                f"{start}..{end}",
                partial(sync_market_calendar, conn, market, start=start, end=end),
            )
            written[market] = outcome.rows
    context.add_output_metadata({f"rows_{market}": rows for market, rows in written.items()})


@asset(group_name=INTERNATIONAL_GROUP)
def us_ohlcv_1d(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """Nightly US daily bars, S&P 500 index (`^GSPC`), and previous-session 15m backfill."""
    now = gemtrade.now().astimezone(UTC)
    alpaca = build_optional_alpaca_client()
    with gemtrade.connect() as conn, httpx.Client(timeout=20.0) as http_client:
        yahoo = YahooClient(http_client)
        outcome = run_recorded(
            conn,
            US_DAILY_JOB_NAME,
            now.date().isoformat(),
            lambda: sync_us_daily(conn, yahoo=yahoo, now=now, alpaca_client=alpaca),
        )
    context.add_output_metadata(outcome_metadata(outcome, US_DAILY_METADATA_KEYS))


@asset(group_name=INTERNATIONAL_GROUP, deps=[us_ohlcv_1d])
def trading_us_corporate_actions(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """US splits/dividends for the US session just closed, before that night's NAV (F-31, I1).

    Yahoo reports an event with the bars `us_ohlcv_1d` just stored, so applying here, ahead of
    `international_portfolio_nav`, keeps the NAV from pricing old quantities at post-split closes.
    """
    session_date = gemtrade.now().astimezone(US_TZ).date()
    _run_trading_job_for(context, gemtrade, "apply-us-corporate-actions", session_date)


INTERNATIONAL_DAILY_METADATA_KEYS = ("symbols_ok", "symbols_failed", "symbols_empty")


def _sync_markets_daily(
    context: AssetExecutionContext, gemtrade: Gemtrade, markets: tuple[str, ...]
) -> None:
    now = gemtrade.now().astimezone(UTC)
    metadata: dict[str, object] = {}
    with gemtrade.connect() as conn, httpx.Client(timeout=20.0) as http_client:
        yahoo = YahooClient(http_client)
        for market in markets:
            outcome = run_recorded(
                conn,
                international_daily_job_name(market),
                now.date().isoformat(),
                partial(sync_international_daily, conn, market=market, yahoo=yahoo, now=now),
            )
            metadata[f"rows_{market}"] = outcome.rows
            metadata[f"status_{market}"] = outcome.status
    context.add_output_metadata(metadata)


@asset(group_name=INTERNATIONAL_GROUP)
def eu_ohlcv_1d(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """XETRA, LSE and Paris daily bars, DAX/FTSE/CAC and Yahoo events (BR-194)."""
    _sync_markets_daily(context, gemtrade, EU_MARKETS)


@asset(group_name=INTERNATIONAL_GROUP)
def tse_ohlcv_1d(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """TSE daily bars, the Nikkei 225 and Yahoo events (BR-194)."""
    _sync_markets_daily(context, gemtrade, TSE_MARKETS)


@asset(group_name=INTERNATIONAL_GROUP, deps=[eu_ohlcv_1d])
def trading_eu_corporate_actions(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """XETRA, LSE and Paris splits/dividends for the session just closed (BR-194, BR-195).

    The job runs at 17:30 UTC, so the UTC date is the session date in Frankfurt, London and Paris.
    """
    session_date = gemtrade.now().astimezone(UTC).date()
    _run_trading_job_for(context, gemtrade, "apply-eu-corporate-actions", session_date)


@asset(group_name=INTERNATIONAL_GROUP, deps=[tse_ohlcv_1d])
def trading_tse_corporate_actions(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """TSE splits/dividends for the Tokyo session just closed (BR-194, BR-195)."""
    session_date = gemtrade.now().astimezone(TOKYO_TZ).date()
    _run_trading_job_for(context, gemtrade, "apply-tse-corporate-actions", session_date)


# Each nightly chain (US, EU, TSE) applies its corporate actions and then writes the NAV; the
# dependencies order the NAV after the chain in whichever job runs, so it never prices old
# quantities at post-split closes (I1).
@asset(
    group_name=INTERNATIONAL_GROUP,
    deps=[
        trading_us_corporate_actions,
        trading_eu_corporate_actions,
        trading_tse_corporate_actions,
    ],
)
def international_portfolio_nav(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """USD NAV and TWR of international accounts for the UTC date (F-31, BR-198)."""
    nav_date = gemtrade.now().astimezone(UTC).date()
    with gemtrade.connect() as conn:
        outcome = run_recorded(
            conn,
            "international_portfolio_nav",
            nav_date.isoformat(),
            lambda: compute_international_nav(conn, nav_date),
        )
    context.add_output_metadata(outcome_metadata(outcome, PORTFOLIO_NAV_METADATA_KEYS))


def _snapshot_market_seasons(
    context: AssetExecutionContext, gemtrade: Gemtrade, markets: tuple[str, ...]
) -> None:
    """One market's failure must not keep the others from being ranked; the asset still fails."""
    now = gemtrade.now().astimezone(UTC)
    metadata: dict[str, MetadataEntry] = {}
    failures: list[str] = []
    with gemtrade.connect() as conn:
        for market in markets:
            try:
                outcome = run_market_seasons(conn, market=market, now=now, record=run_recorded)
            except (Failure, ValueError) as exc:
                failures.append(f"{market}: {exc}")
                continue
            metadata[f"status_{market}"] = to_metadata_value(outcome.status)
            metadata[f"detail_{market}"] = to_metadata_value(outcome.detail)
    if failures:
        raise Failure(
            description=f"season standings failed for {'; '.join(failures)}", metadata=metadata
        )
    context.add_output_metadata(metadata)


# BR-199: each market's seasons are valued and ranked after its own close and its corporate actions.
@asset(group_name=INTERNATIONAL_GROUP, deps=[trading_us_corporate_actions])
def us_season_standings(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """USD season NAV and standings for the New York session just closed."""
    _snapshot_market_seasons(context, gemtrade, ("us",))


@asset(group_name=INTERNATIONAL_GROUP, deps=[trading_eu_corporate_actions])
def eu_season_standings(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """EUR and GBP season NAV and standings for XETRA, LSE and Paris."""
    _snapshot_market_seasons(context, gemtrade, EU_MARKETS)


@asset(group_name=INTERNATIONAL_GROUP, deps=[trading_tse_corporate_actions])
def tse_season_standings(context: AssetExecutionContext, gemtrade: Gemtrade) -> None:
    """JPY season NAV and standings for the Tokyo session just closed."""
    _snapshot_market_seasons(context, gemtrade, TSE_MARKETS)


INTERNATIONAL_ASSETS = [
    trading_calendar_us,
    trading_calendar_international,
    us_ohlcv_1d,
    trading_us_corporate_actions,
    eu_ohlcv_1d,
    tse_ohlcv_1d,
    trading_eu_corporate_actions,
    trading_tse_corporate_actions,
    international_portfolio_nav,
    us_season_standings,
    eu_season_standings,
    tse_season_standings,
]
