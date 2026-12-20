import argparse
import asyncio
import logging
import os
import signal
import sys
import threading
import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime
from pathlib import Path
from typing import cast, get_args

import httpx
import psycopg
import redis

from gemtrade_data.adapters.base import HistoricalSource
from gemtrade_data.adapters.corporate_events import CorporateEventSource
from gemtrade_data.adapters.dnse_catalog import DerivativesCatalogSource, build_dnse_catalog
from gemtrade_data.adapters.dnse_events import DnseEvents
from gemtrade_data.adapters.dnse_source import build_dnse_client
from gemtrade_data.adapters.registry import build_source
from gemtrade_data.adapters.vietcap_financials import VietcapFinancials
from gemtrade_data.alerts.engine import AlertEngine
from gemtrade_data.alerts.store import PgAlertStore
from gemtrade_data.backtest.worker import run_worker
from gemtrade_data.bronze import BronzeWriter
from gemtrade_data.config import DEFAULT_BRONZE_URI, HistoricalSourceName, Settings
from gemtrade_data.db.connection import connect
from gemtrade_data.db.job_runs import JobOutcome, run_job
from gemtrade_data.domain import Exchange
from gemtrade_data.international.alpaca_client import AlpacaClient
from gemtrade_data.international.alpaca_stream import AlpacaIexStream, PgRealtimeBarsStore
from gemtrade_data.international.delayed_poller import PollOutcome, poll_delayed
from gemtrade_data.international.freshness import Freshness
from gemtrade_data.international.fx_poller import FxPollOutcome, FxRatesRepo, poll_fx
from gemtrade_data.international.intl_ingest import (
    IntlMarketDeps,
    LoopTiming,
    load_market_symbols,
    run_intl_ingest,
)
from gemtrade_data.international.markets import (
    EU_JP_MARKETS,
    INTERNATIONAL_MARKETS,
    market_info,
    market_of_symbol,
)
from gemtrade_data.international.seed import seed_international
from gemtrade_data.international.symbols import US_MARKET
from gemtrade_data.international.us_bars_repo import UsBarsRepo
from gemtrade_data.international.us_ingest import (
    load_held_us_symbols,
    load_us_baskets,
    resolve_us_realtime_mode,
    run_us_ingest,
)
from gemtrade_data.international.us_replay import load_fixture, replay_us
from gemtrade_data.international.yahoo_client import AsyncYahooClient, YahooClient
from gemtrade_data.international.yahoo_delayed_source import YahooDelayedSource
from gemtrade_data.jobs.alerts_daily import build_user_notifier
from gemtrade_data.jobs.calendar_markets import (
    MARKET_CALENDAR_CODES,
    US_CALENDAR_JOB_NAME,
    default_market_calendar_window,
    default_us_calendar_window,
    sync_market_calendar,
    sync_us_calendar,
)
from gemtrade_data.jobs.corporate_actions import (
    read_corporate_actions,
    reconcile_corporate_actions,
    upsert_observations,
)
from gemtrade_data.jobs.corporate_actions_postcheck import postcheck_corporate_actions
from gemtrade_data.jobs.corporate_actions_sync import sync_corporate_actions
from gemtrade_data.jobs.derivatives_catalog import seed_derivatives, seed_groups
from gemtrade_data.jobs.entrypoints import (
    compute_indicators,
    evaluate_alerts_1d,
    futures_daily_bars,
    load_selected_instruments,
    rebuild_calendar,
    refresh_outcome,
    report_status,
    run_refresh,
    seed_instruments,
)
from gemtrade_data.jobs.financials_sync import (
    DEFAULT_MAX_SYMBOLS,
    SyncOptions,
    open_ssi_shares_lookup,
    sync_financials,
)
from gemtrade_data.jobs.foreign_flows import JOB_NAME as FOREIGN_JOB_NAME
from gemtrade_data.jobs.foreign_flows import (
    backfill_foreign_flows,
    build_foreign_fetch,
    sync_foreign_flows,
)
from gemtrade_data.jobs.gold_parquet import export_gold_parquet
from gemtrade_data.jobs.ingest_daily import (
    VN_TIMEZONE,
    IngestReport,
    ingest_daily,
    vn_today,
)
from gemtrade_data.jobs.international_daily import (
    international_daily_job_name,
    sync_international_daily,
)
from gemtrade_data.jobs.international_nav import compute_international_nav
from gemtrade_data.jobs.news_fetch import JOB_NAME as NEWS_FETCH_JOB_NAME
from gemtrade_data.jobs.news_fetch import fetch_news
from gemtrade_data.jobs.news_retention import JOB_NAME as NEWS_RETENTION_JOB_NAME
from gemtrade_data.jobs.news_retention import purge_news
from gemtrade_data.jobs.portfolio_nav import PortfolioNavDateError, compute_portfolio_nav
from gemtrade_data.jobs.refresh_daily import RefreshReport
from gemtrade_data.jobs.screener_build import build_screener
from gemtrade_data.jobs.season_nav import run_market_seasons
from gemtrade_data.jobs.season_standings import compute_season_standings
from gemtrade_data.jobs.seed_reference import build_secdefs, seed_reference
from gemtrade_data.jobs.us_daily import (
    US_DAILY_JOB_NAME,
    build_optional_alpaca_client,
    sync_us_daily,
)
from gemtrade_data.jobs.volume_profile import JOB_NAME as VOLUME_PROFILE_JOB_NAME
from gemtrade_data.jobs.volume_profile import compute_volume_profiles
from gemtrade_data.logging_setup import configure_logging
from gemtrade_data.marketdata.bus import MarketSysBus, TickBus
from gemtrade_data.marketdata.clock import LiveClock, ReplayClock
from gemtrade_data.marketdata.replay import (
    ALLOWED_SPEEDS,
    build_replay_file,
    default_replay_market,
    load_replay_ticks,
    run_replay,
)
from gemtrade_data.marketdata.runner import run_live, run_record
from gemtrade_data.realtime.alias_resolver import AliasResolver
from gemtrade_data.realtime.archiver import ArchiverOptions, TickArchiver, run_archiver
from gemtrade_data.realtime.dnse_budget import (
    POLL_SHARE,
    RequestBudget,
    foreign_budget,
    session_budget,
    trades_budget,
)
from gemtrade_data.realtime.dnse_messages import SESSION_MARKETS
from gemtrade_data.realtime.dnse_sessions import DnseSessionSnapshot
from gemtrade_data.realtime.dnse_stream import (
    MAX_CONNECTIONS,
    MAX_PAIRS_PER_CONNECTION,
    BackfillResume,
    build_dnse_stream_source,
)
from gemtrade_data.realtime.dnse_trades import DnseTradeHistory
from gemtrade_data.realtime.failover import FailoverController
from gemtrade_data.realtime.foreign_poller import ForeignPoller
from gemtrade_data.realtime.foreign_store import ForeignStore
from gemtrade_data.realtime.ingestor import run_ingestor
from gemtrade_data.realtime.processor import (
    PgProcessorStore,
    ProcessorDeps,
    ProcessorOptions,
    run_processor,
)
from gemtrade_data.realtime.reference_prices import InstrumentMeta, load_instruments
from gemtrade_data.realtime.rest_poll import RestPollSource
from gemtrade_data.realtime.seq_marks import SeqHighWater, SeqMark, load_seq_marks
from gemtrade_data.realtime.session_hours import (
    CachedTradingCalendar,
    LivePhases,
    SessionPolicy,
    always_in_session,
    earliest_open_ms,
    hose_policy,
    load_trading_day,
    resolve_session_mode,
    session_with_live_phases,
)
from gemtrade_data.realtime.sources import BinanceSource, ReplaySource, TickSource
from gemtrade_data.realtime.universe import (
    CONTINUOUS_FUTURES_ALIASES,
    EXCHANGES,
    ForeignPlan,
    check_budget,
    fit_foreign_to_capacity,
    foreign_plan,
    load_universe,
    validate_exchanges,
)

_LOGGER = logging.getLogger(__name__)

FILE_URI_PREFIX = "file://"
EXIT_SUCCESS = 0
EXIT_FAILED = 1
EXIT_PARTIAL = 2
DEFAULT_VALKEY_URL = "redis://localhost:6380/0"
INGEST_PRIMARIES = ("binance", "replay", "dnse")
INGEST_STANDBYS = ("replay", "rest_poll", "none")
VN_SOURCES = frozenset({"dnse", "rest_poll"})


def _parse_symbols(raw: str) -> list[str]:
    return [part.strip().upper() for part in raw.split(",") if part.strip()]


def _parse_args(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="gemtrade-data")
    parser.add_argument(
        "--source",
        choices=get_args(HistoricalSourceName),
        default=None,
        help="historical source; overrides HISTORICAL_SOURCE",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("seed-instruments")
    derivatives = commands.add_parser(
        "seed-derivatives", help="covered warrant and VN30 futures catalog from DNSE"
    )
    derivatives.add_argument(
        "--cw-file", type=Path, default=None, help="CSV with strike, ratio and maturity per CW"
    )
    commands.add_parser("seed-groups", help="VN30 and CW:<underlying> instrument groups")
    reference = commands.add_parser(
        "seed-reference",
        help="today's ref/ceil/floor from DNSE security_definition (paced: ~2 h for all symbols)",
    )
    reference.add_argument("--symbols", type=lambda raw: raw.upper().split(","), default=None)
    reference.add_argument(
        "--date", type=date.fromisoformat, default=None, help="trading date; default VN today"
    )

    calendar = commands.add_parser("build-calendar")
    calendar.add_argument("--market", choices=["vn", *MARKET_CALENDAR_CODES], default="vn")
    calendar.add_argument("--start", type=date.fromisoformat, default=None)
    calendar.add_argument("--end", type=date.fromisoformat, default=None)

    seed_intl = commands.add_parser(
        "seed-international",
        help="seed international universe instruments and groups from committed CSV",
    )
    seed_intl.add_argument("--market", choices=["us", *EU_JP_MARKETS], required=True)
    seed_intl.add_argument("--csv", type=Path, default=None)

    sync_us = commands.add_parser(
        "sync-us-daily",
        help="sync US daily bars, ^GSPC index, and previous-session 15m delayed backfill",
    )
    sync_us.add_argument("--symbols", type=_parse_symbols, default=None)

    sync_intl = commands.add_parser(
        "sync-international-daily",
        help="sync XETRA, LSE, Paris or TSE daily bars, the benchmark index and Yahoo events",
    )
    sync_intl.add_argument("--market", choices=EU_JP_MARKETS, required=True)
    sync_intl.add_argument("--symbols", type=_parse_symbols, default=None)

    ingest = commands.add_parser("ingest-daily")
    ingest.add_argument("--start", type=date.fromisoformat, required=True)
    ingest.add_argument("--end", type=date.fromisoformat, default=None)
    ingest.add_argument("--symbols", type=lambda raw: raw.split(","), default=None)
    ingest.add_argument("--exchanges", type=lambda raw: raw.split(","), default=None)
    ingest.add_argument("--incremental", action="store_true")

    refresh = commands.add_parser("refresh-daily")
    refresh.add_argument("--symbols", type=lambda raw: raw.split(","), default=None)
    refresh.add_argument("--exchanges", type=lambda raw: raw.split(","), default=None)

    indicators = commands.add_parser("compute-indicators")
    indicators.add_argument("--symbols", type=lambda raw: raw.split(","), default=None)

    futures_daily = commands.add_parser(
        "futures-daily-bars",
        help="aggregate futures 1m bars into ohlcv_1d for a VN trading date",
    )
    futures_daily.add_argument(
        "--date", type=date.fromisoformat, default=None, help="trading date; default VN today"
    )

    eval_alerts = commands.add_parser(
        "evaluate-alerts",
        help="evaluate active 1D alerts against ohlcv_1d for a VN trading date",
    )
    eval_alerts.add_argument(
        "--date", type=date.fromisoformat, default=None, help="trading date; default VN today"
    )

    portfolio_nav = commands.add_parser(
        "portfolio-nav",
        help="snapshot daily portfolio NAV and TWR index for a VN trading date",
    )
    portfolio_nav.add_argument(
        "--date", type=date.fromisoformat, default=None, help="trading date; default VN today"
    )

    international_nav = commands.add_parser(
        "international-nav",
        help="snapshot daily USD NAV and TWR index of international accounts for a UTC date",
    )
    international_nav.add_argument(
        "--date", type=date.fromisoformat, default=None, help="UTC date; default UTC today"
    )

    season_standings = commands.add_parser(
        "season-standings",
        help="snapshot daily season standings for running and newly finished seasons",
    )
    season_standings.add_argument(
        "--market",
        choices=("vn", *INTERNATIONAL_MARKETS),
        default="vn",
        help="season market (BR-199); a non-VN market also writes the season NAV first",
    )
    season_standings.add_argument(
        "--date", type=date.fromisoformat, default=None, help="VN only: trading date; default today"
    )

    commands.add_parser("news-fetch", help="fetch every enabled RSS news source (F-29)")
    commands.add_parser("news-purge", help="delete news older than 90 days (BR-152)")
    volume_profile = commands.add_parser(
        "volume-profile", help="average intraday volume profile of the previous 20 sessions"
    )
    volume_profile.add_argument(
        "--date", type=date.fromisoformat, default=None, help="trading date; default VN today"
    )

    ingest_live = commands.add_parser(
        "ingest", help="realtime ingestor with active-standby failover"
    )
    ingest_live.add_argument("--primary", choices=INGEST_PRIMARIES, required=True)
    ingest_live.add_argument("--standby", choices=INGEST_STANDBYS, default="none")
    ingest_live.add_argument("--replay-file", type=Path, default=None)
    ingest_live.add_argument(
        "--allow-replay-standby",
        action="store_true",
        help="dev only: let a replay file stand by for a live dnse feed",
    )
    ingest_live.add_argument("--standby-file", type=Path, default=None)
    ingest_live.add_argument("--session", choices=("auto", "hose", "always"), default="auto")
    ingest_live.add_argument("--replay-speed", type=int, choices=ALLOWED_SPEEDS, default=1)
    ingest_live.add_argument(
        "--replay-market",
        default=None,
        help="SessionEvent market of the replay source(s); default HOSE for bare VN symbols, "
        "else the symbol prefix (BINANCE)",
    )
    ingest_live.add_argument(
        "--symbols",
        type=_parse_symbols,
        default=None,
        help="binance pairs, or VN instruments for dnse/rest_poll (VN30F1M/VN30F2M resolve to "
        "the front contracts)",
    )
    ingest_live.add_argument(
        "--standby-symbols",
        type=_parse_symbols,
        default=None,
        help="subset of --symbols polled by --standby rest_poll (default: all --symbols)",
    )
    ingest_live.add_argument(
        "--poll-interval",
        type=float,
        default=None,
        help=(
            "rest_poll seconds between rounds; "
            "default max(5, ~0.514 x symbols) to share the DNSE REST quota"
        ),
    )

    ingest_us = commands.add_parser(
        "ingest-us",
        help="US market data ingestor (15m delayed SIP + optional Alpaca IEX 30-symbol realtime)",
    )
    ingest_us.add_argument(
        "--us-realtime",
        action="store_true",
        help="enable Alpaca IEX WebSocket stream for the 30 US_REALTIME symbols",
    )

    ingest_intl = commands.add_parser(
        "ingest-intl",
        help="XETRA, LSE, Euronext Paris and TSE 15-minute delayed bars from Yahoo (F-31)",
    )
    ingest_intl.add_argument(
        "--markets",
        type=_parse_intl_markets,
        default=EU_JP_MARKETS,
        help="comma-separated subset of xetra,lse,paris,tse (default: all four)",
    )

    replay_us_parser = commands.add_parser(
        "replay-us",
        help="replay a recorded US session fixture into the streams ingest-us writes (demo, E2E)",
    )
    replay_us_parser.add_argument(
        "--fixture", type=Path, required=True, help="JSON file with bars_1m, bars_15m, fx_rates"
    )
    replay_us_parser.add_argument(
        "--valkey-only",
        action="store_true",
        help="skip Postgres (ohlcv_1m, ohlcv_15m_delayed, fx_rates); write Valkey only",
    )

    process = commands.add_parser(
        "process", help="stream processor: 1m bars, quotes and coalesced publishes"
    )
    process.add_argument(
        "--clock",
        choices=("live", "replay"),
        default="live",
        help="replay follows tick time, for feeds replayed from old recordings",
    )
    process.add_argument("--consumer", default=ProcessorOptions.consumer)

    archive = commands.add_parser(
        "archive", help="tick archiver: md:ticks to bronze Parquet, acked after the file is on disk"
    )
    archive.add_argument("--consumer", default=ArchiverOptions.consumer)

    universe = commands.add_parser(
        "universe", help="print prioritized DNSE stream symbol list from instruments"
    )
    universe.add_argument(
        "--exchanges",
        type=lambda raw: raw.split(","),
        default=list(EXCHANGES),
        help=f"comma-separated exchanges (default: {','.join(EXCHANGES)})",
    )

    for command in (universe, ingest_live):
        command.add_argument(
            "--foreign-exchanges",
            default="HOSE",
            help="HOSE foreign.G1 stream plus HNX/UPCOM REST; empty disables foreign data",
        )

    corp_import = commands.add_parser(
        "import-corporate-actions",
        help="import manual corporate actions from CSV and reconcile into corporate_actions",
    )
    corp_import.add_argument("--file", type=Path, required=True)

    corp_actions = commands.add_parser(
        "corporate-actions", help="sync and post-check corporate actions"
    ).add_subparsers(dest="ca_command", required=True)
    corp_sync = corp_actions.add_parser("sync")
    corp_sync.add_argument("--since", type=date.fromisoformat, default=None)
    corp_actions.add_parser("postcheck")

    foreign = commands.add_parser("sync-foreign-flows", help="sync daily foreign trading totals")
    foreign.add_argument("--date", type=date.fromisoformat, default=None)
    foreign.add_argument("--backfill-from", type=date.fromisoformat, default=None)
    foreign.add_argument("--symbols", type=_parse_symbols, default=None)

    financials = commands.add_parser(
        "sync-financials",
        help="sync Vietcap financial statements and company profiles",
    )
    financials.add_argument("--max-symbols", type=int, default=DEFAULT_MAX_SYMBOLS)
    financials.add_argument("--symbols", type=_parse_symbols, default=None)

    commands.add_parser(
        "build-screener",
        help="build gold.screener_snapshot and daily history via dbt",
    )

    commands.add_parser(
        "export-gold",
        help="export ohlcv_1d (by year) and instruments to gold Parquet files",
    )

    bt_worker = commands.add_parser(
        "backtest-worker",
        help="poll backtest_runs queue and execute pending backtests",
    )
    bt_worker.add_argument(
        "--once",
        action="store_true",
        help="claim and process at most one queued run, then exit",
    )

    market = commands.add_parser("md").add_subparsers(dest="md_command", required=True)
    live = market.add_parser("live")
    _add_md_source_args(live)
    live.add_argument("--seconds", type=float, default=None, help="stop after N seconds")
    record = market.add_parser("record")
    _add_md_source_args(record)
    record.add_argument("--minutes", type=float, required=True)
    record.add_argument("--out", type=Path, required=True)
    replay = market.add_parser("replay")
    replay.add_argument("--file", type=Path, required=True)
    replay.add_argument("--speed", type=int, choices=ALLOWED_SPEEDS, default=1)
    replay.add_argument(
        "--market",
        default=None,
        help="SessionEvent market; default HOSE for bare VN symbols, else the symbol prefix",
    )
    build = market.add_parser(
        "build-replay", help="one replay file from a day of archived ticks (bronze)"
    )
    build.add_argument("--src", default="dnse", help="archived source, e.g. dnse or rest_poll")
    build.add_argument("--date", type=date.fromisoformat, required=True, help="VN trading date")
    build.add_argument("--out", type=Path, required=True)
    build.add_argument(
        "--bronze-dir", type=Path, default=None, help="default: from BRONZE_URI (file:// only)"
    )
    args = parser.parse_args(argv)
    if args.command == "build-calendar" and args.market == "vn" and args.start is None:
        parser.error("--start is required when --market is vn")
    return args


def _add_md_source_args(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--source", dest="md_source", choices=["binance"], default="binance")
    parser.add_argument("--symbols", type=lambda raw: raw.upper().split(","), required=True)


def _run_md(args: argparse.Namespace) -> int:
    if args.md_command == "build-replay":
        return _build_replay(args)
    if args.md_command == "record":
        count = run_record(args.symbols, args.minutes, args.out)
        print(f"recorded {count} ticks to {args.out}")
        return EXIT_SUCCESS
    configure_logging()
    client = redis.Redis.from_url(os.environ.get("VALKEY_URL", DEFAULT_VALKEY_URL))
    if args.md_command == "replay":
        return _run_replay(args, TickBus(client))
    count = run_live(TickBus(client), args.symbols, args.seconds)
    print(f"published {count} ticks")
    return EXIT_SUCCESS


def _build_replay(args: argparse.Namespace) -> int:
    bronze = args.bronze_dir or _bronze_ticks_dir(
        os.environ.get("BRONZE_URI") or DEFAULT_BRONZE_URI
    )
    day_dir = bronze / args.src / "ticks" / f"dt={args.date.isoformat()}"
    count = build_replay_file(day_dir, args.out)
    print(f"wrote {count} ticks from {day_dir} to {args.out}")
    return EXIT_SUCCESS


def _run_replay(args: argparse.Namespace, bus: TickBus) -> int:
    ticks = load_replay_ticks(args.file)
    report = run_replay(ticks, bus, ReplayClock(), speed=args.speed, market=args.market)
    print(
        f"replayed {report.ticks_published} ticks, {report.clock_events} clock events "
        f"in {report.wall_seconds:.1f}s at x{args.speed}"
    )
    return EXIT_SUCCESS


@dataclass(frozen=True)
class VnMarket:
    """What the DNSE-backed ingest sources need from the database."""

    symbols: list[str]
    instruments: dict[str, InstrumentMeta]
    standby_symbols: Sequence[str] = ()

    def __post_init__(self) -> None:
        if not self.standby_symbols:
            object.__setattr__(self, "standby_symbols", self.symbols)


@dataclass(frozen=True)
class VnContext:
    load_market: Callable[[Sequence[str], Sequence[str] | None], VnMarket]
    session: SessionPolicy
    # Seq marks of today persisted by a previous ingestor (empty on a fresh start).
    marks: Mapping[str, SeqMark] = field(default_factory=dict)


@dataclass(frozen=True)
class _VnRuntime:
    """Shared by the dnse and rest_poll sources: one API key, so one set of quotas."""

    market: VnMarket
    session: SessionPolicy
    clock: LiveClock
    trades: RequestBudget
    sessions: RequestBudget
    resume: BackfillResume
    foreign: ForeignPlan


def resolve_aliases(requested: Sequence[str], aliases: Mapping[str, str]) -> list[str]:
    resolved = []
    for symbol in requested:
        target = aliases.get(symbol, symbol)
        if target != symbol:
            print(
                f"ingest: {symbol} -> {target} (re-resolved daily at trading-date roll)",
                file=sys.stderr,
            )
        resolved.append(target)
    return resolved


def load_continuous_futures(settings: Settings, trading_date: date) -> dict[str, str]:
    with connect(settings) as conn:
        rows = conn.execute(
            "SELECT alias, symbol FROM continuous_futures_on(%s)", (trading_date,)
        ).fetchall()
    return {str(row[0]): str(row[1]) for row in rows}


def _load_instruments(settings: Settings) -> dict[str, InstrumentMeta]:
    with connect(settings) as conn:
        return load_instruments(conn)


def resolve_standby_symbols(
    standby_requested: Sequence[str] | None,
    primary_symbols: Sequence[str],
    aliases: Mapping[str, str],
) -> list[str]:
    if standby_requested is None:
        return list(primary_symbols)
    resolved = list(dict.fromkeys(resolve_aliases(standby_requested, aliases)))
    primary_set = set(primary_symbols)
    extra = [symbol for symbol in resolved if symbol not in primary_set]
    if extra:
        raise ValueError(
            f"--standby-symbols contains symbol(s) not in --symbols: {', '.join(extra)}"
        )
    return resolved


def _parse_intl_markets(raw: str) -> tuple[str, ...]:
    markets = tuple(part.strip().lower() for part in raw.split(",") if part.strip())
    unknown = [market for market in markets if market not in EU_JP_MARKETS]
    if unknown or not markets:
        allowed = ",".join(EU_JP_MARKETS)
        raise argparse.ArgumentTypeError(
            f"unknown market(s) {', '.join(unknown) or raw!r}; use a subset of {allowed}"
        )
    return markets


def _is_international_symbol(symbol: str) -> bool:
    return market_of_symbol(symbol) != "vn"


def load_vn_market(
    settings: Settings,
    requested: Sequence[str],
    alias_resolver: AliasResolver | None = None,
    trading_date: date | None = None,
    standby_requested: Sequence[str] | None = None,
) -> VnMarket:
    day = trading_date or vn_today()
    excluded = [symbol for symbol in requested if _is_international_symbol(symbol)]
    if excluded:
        _LOGGER.warning("DNSE ignoring international symbols: %s", ", ".join(excluded))
        requested = [symbol for symbol in requested if not _is_international_symbol(symbol)]
        if not requested:
            raise ValueError("DNSE requires at least one Vietnamese symbol")
    if standby_requested is not None:
        excluded_standby = [s for s in standby_requested if _is_international_symbol(s)]
        if excluded_standby:
            _LOGGER.warning(
                "DNSE ignoring international standby symbols: %s", ", ".join(excluded_standby)
            )
            standby_requested = [s for s in standby_requested if not _is_international_symbol(s)]
            if not standby_requested:
                raise ValueError("--standby-symbols requires at least one Vietnamese symbol")
    with connect(settings) as conn:
        instruments = load_instruments(conn)
        if alias_resolver is None:
            rows = conn.execute(
                "SELECT alias, symbol FROM continuous_futures_on(%s)", (day,)
            ).fetchall()
            aliases: Mapping[str, str] = {str(row[0]): str(row[1]) for row in rows}
            symbols = list(dict.fromkeys(resolve_aliases(requested, aliases)))
        else:
            symbols = alias_resolver.resolve(requested, day)
            aliases = alias_resolver.aliases
            resolve_aliases(requested, aliases)
    standby_symbols = resolve_standby_symbols(standby_requested, symbols, aliases)
    market = VnMarket(symbols, instruments, standby_symbols=standby_symbols)
    skipped = len(market.symbols) - len(market.standby_symbols)
    if skipped > 0:
        print(
            f"ingest: seed-reference skipped for {skipped} symbols outside --standby-symbols; "
            "the 06:00 job covers them",
            file=sys.stderr,
        )
    seed_missing_references(settings, market.standby_symbols)
    return market


def seed_missing_references(settings: Settings, symbols: Sequence[str]) -> None:
    """Today's limits for the subscribed symbols when the 06:00 run has not stored them
    (e.g. the ingestor starts on a fresh machine); fetches only the missing ones."""
    try:
        with connect(settings) as conn:
            outcome = seed_reference(
                conn, build_secdefs(settings), trading_date=vn_today(), symbols=symbols
            )
    except Exception as exc:
        # Quotes fall back to yesterday's close; never a reason not to ingest.
        print(f"ingest: seed-reference for the subscribed symbols failed: {exc!r}", file=sys.stderr)
        return
    if outcome.rows or outcome.status != "success":
        print(f"ingest: seed-reference {outcome.status}: {outcome.rows} rows", file=sys.stderr)


def _build_ingest_source(
    spec: tuple[str, str, Path | None], args: argparse.Namespace, vn: _VnRuntime | None
) -> TickSource:
    kind, name, replay_file = spec
    if kind == "binance":
        if not args.symbols:
            raise ValueError("--symbols is required when binance is an ingest source")
        return BinanceSource(args.symbols)
    if vn is not None and kind in VN_SOURCES:
        return _build_vn_source(kind, args, vn)
    if replay_file is None:
        raise ValueError(f"source {name} has no replay file; check --replay-file/--standby-file")
    # Looping, so a dev feed behaves like a live one that never reports market close.
    return ReplaySource(replay_file, args.replay_speed, args.replay_market, name=name, loop=True)


def _build_vn_source(kind: str, args: argparse.Namespace, vn: _VnRuntime) -> TickSource:
    settings = Settings.from_env()
    # One client per source (each runs REST calls in its own worker threads); quotas shared.
    client = build_dnse_client(settings)
    sessions = DnseSessionSnapshot(client, clock=vn.clock, budget=vn.sessions)
    market = vn.market

    def reload_instruments() -> dict[str, InstrumentMeta]:
        return _load_instruments(Settings.from_env())

    if kind == "dnse":
        return build_dnse_stream_source(
            settings,
            market.symbols,
            instruments=market.instruments,
            history=DnseTradeHistory(client, budget=vn.trades),
            clock=vn.clock,
            sessions=sessions,
            resume=vn.resume,
            foreign_symbols=vn.foreign.stream,
            reload_instruments=reload_instruments,
        )
    return RestPollSource(
        DnseTradeHistory(client, budget=vn.trades, share=POLL_SHARE),
        market.standby_symbols,
        instruments=market.instruments,
        clock=vn.clock,
        session=vn.session,
        sessions=sessions,
        interval_s=args.poll_interval,
        reload_instruments=reload_instruments,
    )


def _source_market(kind: str, replay_file: Path | None, replay_market: str | None) -> str:
    if kind in VN_SOURCES:
        return "HOSE"
    if kind == "binance" or replay_file is None:
        return "BINANCE"
    return replay_market or default_replay_market(load_replay_ticks(replay_file))


def build_ingest_sources(
    args: argparse.Namespace, specs: Sequence[tuple[str, str, Path | None]], vn: VnContext
) -> list[TickSource]:
    sources, _ = _prepare_ingest(args, specs, vn, LiveClock())
    return sources


def _prepare_ingest(
    args: argparse.Namespace,
    specs: Sequence[tuple[str, str, Path | None]],
    vn: VnContext,
    clock: LiveClock,
) -> tuple[list[TickSource], ForeignPlan]:
    runtime: _VnRuntime | None = None
    foreign = ForeignPlan((), {})
    if any(kind in VN_SOURCES for kind, _, _ in specs):
        if not args.symbols:
            raise ValueError("--symbols is required when dnse or rest_poll is an ingest source")
        market = vn.load_market(args.symbols, args.standby_symbols)
        if args.primary == "dnse":
            foreign = _fit_foreign(
                foreign_plan(market.symbols, market.instruments, args.foreign_exchanges),
                market.symbols,
            )
        elif args.foreign_exchanges.strip():
            _LOGGER.warning(
                "foreign flows are off: --foreign-exchanges needs --primary dnse (got %s)",
                args.primary,
            )
        runtime = _VnRuntime(
            market=market,
            foreign=foreign,
            session=vn.session,
            clock=clock,
            trades=trades_budget(clock),
            sessions=session_budget(clock),
            resume=BackfillResume(
                from_ms={sym: mark.ts for sym, mark in vn.marks.items()},
                session_open_ms=earliest_open_ms(clock.trading_date()),
            ),
        )
    return [_build_ingest_source(spec, args, runtime) for spec in specs], foreign


def _ingest_specs(args: argparse.Namespace) -> list[tuple[str, str, Path | None]]:
    """(kind, source name, replay file) per source; same-kind pairs get a `-standby` suffix."""
    specs = [(args.primary, args.primary, args.replay_file)]
    if args.standby != "none":
        standby_name = f"{args.standby}-standby" if args.standby == args.primary else args.standby
        standby_file = args.standby_file
        if args.standby == "replay" and standby_file is None and args.primary != "replay":
            standby_file = args.replay_file
        if args.standby == args.primary and standby_file == args.replay_file:
            raise ValueError("a same-kind --standby needs its own --standby-file")
        specs.append((args.standby, standby_name, standby_file))
    if args.standby_symbols is not None and args.standby != "rest_poll":
        raise ValueError(
            f"--standby-symbols requires --standby rest_poll (got --standby {args.standby})"
        )
    if args.primary in VN_SOURCES and args.standby == "replay" and not args.allow_replay_standby:
        raise ValueError(
            f"--standby replay behind --primary {args.primary} would publish an old recording "
            "into the live market on failover; use --standby rest_poll, or pass "
            "--allow-replay-standby for a dev demo"
        )
    for kind, name, replay_file in specs:
        # Checked up front: the session mode reads the replay file before sources are built.
        if kind == "replay" and replay_file is None:
            flag = "--replay-file" if name == kind else "--standby-file"
            raise ValueError(f"{flag} is required when replay is an ingest source")
    return specs


def _run_ingest(args: argparse.Namespace) -> int:
    configure_logging()
    specs = _ingest_specs(args)
    standby = specs[1][1] if len(specs) > 1 else None

    def load_day(day: date) -> bool | None:
        # Settings are read lazily: replay-only runs need no DATABASE_URL to fail fast.
        with connect(Settings.from_env()) as conn:
            return load_trading_day(conn, day)

    markets = [_source_market(kind, file, args.replay_market) for kind, _, file in specs]
    mode = resolve_session_mode(args.session, markets)
    # Shared with the ingestor: a live HOSE phase also wakes rest_poll up.
    phases = LivePhases()
    session = (
        always_in_session
        if mode == "always"
        else session_with_live_phases(hose_policy(CachedTradingCalendar(load_day)), phases)
    )
    client = redis.Redis.from_url(os.environ.get("VALKEY_URL", DEFAULT_VALKEY_URL))
    clock = LiveClock()
    today = clock.trading_date()
    marks = load_seq_marks(client, today)
    alias_resolver = (
        AliasResolver(lambda day: load_continuous_futures(Settings.from_env(), day))
        if any(kind in VN_SOURCES for kind, _, _ in specs)
        else None
    )
    vn = VnContext(
        lambda symbols, standby_symbols: load_vn_market(
            Settings.from_env(),
            symbols,
            alias_resolver,
            today,
            standby_requested=standby_symbols,
        ),
        session,
        marks,
    )
    sources, foreign = _prepare_ingest(args, specs, vn, clock)
    store = ForeignStore(client) if foreign.stream or foreign.poll else None
    poller = None
    if foreign.poll and store:
        poller = ForeignPoller(
            build_dnse_client(Settings.from_env()),
            store,
            foreign_budget(clock),
            clock,
            foreign.poll,
            phases=phases,
        )
    ingest = run_ingestor(
        sources,
        FailoverController(specs[0][1], standby),
        TickBus(client),
        clock,
        session=session,
        phases=phases,
        seq_marks=SeqHighWater({today: marks}),
        foreign_store=store,
        foreign_poller=poller,
        alias_resolver=alias_resolver,
    )
    try:
        asyncio.run(ingest)
    except KeyboardInterrupt:
        return EXIT_SUCCESS
    # run_ingestor only returns once every source has ended for good.
    print("ingest stopped: every source was lost", file=sys.stderr)
    return EXIT_FAILED


async def _run_ingest_us_async(
    settings: Settings,
    valkey: redis.Redis,
    key_id: str,
    secret: str,
    realtime_enabled: bool,
) -> int:
    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    previous_sigterm = signal.signal(
        signal.SIGTERM, lambda _signum, _frame: loop.call_soon_threadsafe(stop_event.set)
    )
    us_repo: UsBarsRepo | None = None
    bars_1m_store: PgRealtimeBarsStore | None = None
    fx_repo: FxRatesRepo | None = None
    try:
        with connect(settings, autocommit=True) as basket_conn:
            realtime_symbols, delayed_only_symbols = load_us_baskets(basket_conn)
        us_repo = UsBarsRepo(connect=lambda: connect(settings, autocommit=True))
        bars_1m_store = PgRealtimeBarsStore(connect=lambda: connect(settings, autocommit=True))
        fx_repo = FxRatesRepo(connect=lambda: connect(settings, autocommit=True))
        freshness = Freshness(valkey, session_window=us_repo.session_for)
        active_delayed: set[str] = set(delayed_only_symbols)
        if not realtime_enabled:
            active_delayed.update(realtime_symbols)

        def _held_symbols() -> list[str]:
            with connect(settings, autocommit=True) as held_conn:
                return load_held_us_symbols(held_conn)

        def _session_open_for(moment: datetime) -> datetime | None:
            assert us_repo is not None
            window = us_repo.session_for(US_MARKET, moment)
            return window.opens_at if window is not None else None

        async with httpx.AsyncClient(timeout=30.0) as http:
            alpaca_client = AlpacaClient(http, key_id, secret)
            yahoo_client = AsyncYahooClient(http)

            async def run_delayed(now: datetime, symbols: Sequence[str]) -> PollOutcome:
                assert us_repo is not None
                if not key_id or not secret:
                    _LOGGER.warning(
                        "US delayed poll skipped: missing ALPACA_API_KEY / ALPACA_API_SECRET"
                    )
                    return PollOutcome(
                        status="failed",
                        requested=len(symbols),
                        bars_fetched=0,
                        bars_written=0,
                        symbols_ok=0,
                        symbols_failed=len(symbols),
                        market_status=freshness.market_status(US_MARKET, now),
                    )
                return await poll_delayed(
                    now,
                    client=alpaca_client,
                    repo=us_repo,
                    freshness=freshness,
                    bus=valkey,
                    symbols=symbols,
                )

            async def run_fx(now: datetime) -> FxPollOutcome:
                assert fx_repo is not None
                return await poll_fx(now, client=yahoo_client, repo=fx_repo)

            stream_runner = None
            if realtime_enabled and realtime_symbols:
                stream = AlpacaIexStream(
                    key_id,
                    secret,
                    symbols=realtime_symbols,
                    rest_client=alpaca_client,
                    store=bars_1m_store,
                    freshness=freshness,
                    valkey=valkey,
                    active_delayed_symbols=active_delayed,
                    session_open_lookup=_session_open_for,
                )
                stream_runner = stream.run

            await run_us_ingest(
                clock=lambda: datetime.now(UTC),
                sleep=asyncio.sleep,
                poll_delayed=run_delayed,
                poll_fx=run_fx,
                session_lookup=us_repo.session_for,
                freshness=freshness,
                bus=MarketSysBus(valkey, "us"),
                valkey=valkey,
                realtime_symbols=realtime_symbols,
                delayed_symbols=delayed_only_symbols,
                active_delayed_symbols=active_delayed,
                stream_runner=stream_runner,
                held_symbols=_held_symbols,
                stop_event=stop_event,
            )
        return EXIT_SUCCESS
    finally:
        signal.signal(signal.SIGTERM, previous_sigterm)
        if us_repo is not None:
            us_repo.close()
        if bars_1m_store is not None:
            bars_1m_store.close()
        if fx_repo is not None:
            fx_repo.close()


def _run_ingest_us(args: argparse.Namespace) -> int:
    configure_logging()
    settings = Settings.from_env()
    key_id = os.environ.get("ALPACA_API_KEY", "").strip()
    secret = os.environ.get("ALPACA_API_SECRET", "").strip()
    realtime_enabled, reason = resolve_us_realtime_mode(bool(args.us_realtime), os.environ)
    if not realtime_enabled:
        _LOGGER.info("%s", reason)
    valkey = redis.Redis.from_url(
        os.environ.get("VALKEY_URL", DEFAULT_VALKEY_URL), decode_responses=True
    )
    try:
        return asyncio.run(_run_ingest_us_async(settings, valkey, key_id, secret, realtime_enabled))
    except KeyboardInterrupt:
        return EXIT_SUCCESS
    finally:
        valkey.close()


def _intl_market_deps(
    settings: Settings,
    market: str,
    *,
    valkey: redis.Redis,
    yahoo: AsyncYahooClient,
) -> tuple[IntlMarketDeps, UsBarsRepo]:
    repo = UsBarsRepo(connect=lambda: connect(settings, autocommit=True))
    freshness = Freshness(valkey, session_window=repo.session_for)
    source = YahooDelayedSource(yahoo, market_info(market))

    def symbols() -> list[str]:
        with connect(settings, autocommit=True) as conn:
            return load_market_symbols(conn, market)

    async def run_delayed(now: datetime, batch: Sequence[str]) -> PollOutcome:
        return await poll_delayed(
            now,
            client=source,
            repo=repo,
            freshness=freshness,
            bus=valkey,
            symbols=batch,
            market=market,
            feed="sip",
            timeframe="15m",
        )

    deps = IntlMarketDeps(
        market=market,
        poll_delayed=run_delayed,
        session_lookup=repo.session_for,
        market_status=freshness.market_status,
        bus=MarketSysBus(valkey, market),
        symbols=symbols,
    )
    return deps, repo


async def _run_ingest_intl_async(
    settings: Settings, valkey: redis.Redis, markets: Sequence[str]
) -> int:
    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    previous_sigterm = signal.signal(
        signal.SIGTERM, lambda _signum, _frame: loop.call_soon_threadsafe(stop_event.set)
    )
    repos: list[UsBarsRepo] = []
    try:
        async with httpx.AsyncClient(timeout=30.0) as http:
            yahoo = AsyncYahooClient(http)
            market_deps: list[IntlMarketDeps] = []
            for market in markets:
                deps, repo = _intl_market_deps(settings, market, valkey=valkey, yahoo=yahoo)
                market_deps.append(deps)
                repos.append(repo)
            timing = LoopTiming(clock=lambda: datetime.now(UTC), sleep=asyncio.sleep)
            await run_intl_ingest(market_deps, timing=timing, stop=stop_event)
        return EXIT_SUCCESS
    finally:
        signal.signal(signal.SIGTERM, previous_sigterm)
        for repo in repos:
            repo.close()


def _run_ingest_intl(args: argparse.Namespace) -> int:
    configure_logging()
    settings = Settings.from_env()
    valkey = redis.Redis.from_url(
        os.environ.get("VALKEY_URL", DEFAULT_VALKEY_URL), decode_responses=True
    )
    try:
        return asyncio.run(_run_ingest_intl_async(settings, valkey, args.markets))
    except KeyboardInterrupt:
        return EXIT_SUCCESS
    finally:
        valkey.close()


def _run_replay_us(args: argparse.Namespace) -> int:
    configure_logging()
    fixture = load_fixture(args.fixture)
    valkey = redis.Redis.from_url(
        os.environ.get("VALKEY_URL", DEFAULT_VALKEY_URL), decode_responses=True
    )
    freshness = Freshness(valkey)
    try:
        if args.valkey_only:
            report = replay_us(fixture, valkey=valkey, freshness=freshness)
        else:
            settings = Settings.from_env()
            bars_1m_store = PgRealtimeBarsStore(connect=lambda: connect(settings, autocommit=True))
            us_repo = UsBarsRepo(connect=lambda: connect(settings, autocommit=True))
            fx_repo = FxRatesRepo(connect=lambda: connect(settings, autocommit=True))
            try:
                report = replay_us(
                    fixture,
                    valkey=valkey,
                    freshness=freshness,
                    bars_1m_store=bars_1m_store,
                    delayed_store=us_repo,
                    fx_store=fx_repo,
                )
            finally:
                bars_1m_store.close()
                us_repo.close()
                fx_repo.close()
    finally:
        valkey.close()
    print(
        f"replayed {report.bars_1m} 1m bars, {report.bars_15m} 15m bars, "
        f"{report.fx_rates} FX rates from {args.fixture}"
    )
    return EXIT_SUCCESS


def _run_process(args: argparse.Namespace) -> int:
    configure_logging()
    settings = Settings.from_env()
    # The processor reads stream fields and hashes as text.
    client = redis.Redis.from_url(
        os.environ.get("VALKEY_URL", DEFAULT_VALKEY_URL), decode_responses=True
    )
    clock = ReplayClock() if args.clock == "replay" else LiveClock()
    alerts = AlertEngine(PgAlertStore(lambda: connect(settings)), clock)
    deps = ProcessorDeps(client, PgProcessorStore(lambda: connect(settings)), clock, alerts=alerts)
    try:
        run_processor(deps, ProcessorOptions(consumer=args.consumer))
    except KeyboardInterrupt:
        return EXIT_SUCCESS
    finally:
        client.close()
    return EXIT_SUCCESS


def _bronze_ticks_dir(bronze_uri: str) -> Path:
    if not bronze_uri.startswith(FILE_URI_PREFIX):
        raise ValueError(
            f"archive writes local files only; BRONZE_URI is {bronze_uri!r},"
            f" set it to {FILE_URI_PREFIX}<dir> (the compose bronze volume is /bronze)"
        )
    return Path(bronze_uri.removeprefix(FILE_URI_PREFIX)) / "bronze"


def _run_archive(args: argparse.Namespace) -> int:
    configure_logging()
    # Not Settings.from_env(): the archiver needs no database, so DATABASE_URL stays optional.
    archiver = TickArchiver(_bronze_ticks_dir(os.environ.get("BRONZE_URI") or DEFAULT_BRONZE_URI))
    archiver.remove_stale_tmp()
    client = redis.Redis.from_url(
        os.environ.get("VALKEY_URL", DEFAULT_VALKEY_URL), decode_responses=True
    )
    stop = threading.Event()
    previous = signal.signal(signal.SIGTERM, lambda _signum, _frame: stop.set())
    try:
        run_archiver(
            client, archiver, LiveClock(), ArchiverOptions(consumer=args.consumer), stop.is_set
        )
    except KeyboardInterrupt:
        return EXIT_SUCCESS
    finally:
        signal.signal(signal.SIGTERM, previous)
        client.close()
    return EXIT_SUCCESS


def _run_backtest_worker(args: argparse.Namespace) -> int:
    configure_logging()
    settings = Settings.from_env()
    stop = threading.Event()
    previous = signal.signal(signal.SIGTERM, lambda _signum, _frame: stop.set())
    try:
        processed = run_worker(settings, once=bool(args.once), stop_event=stop)
        print(f"backtest-worker: processed {processed} run(s)")
        return EXIT_SUCCESS
    except KeyboardInterrupt:
        return EXIT_SUCCESS
    finally:
        signal.signal(signal.SIGTERM, previous)


def _fit_foreign(plan: ForeignPlan, symbols: Sequence[str]) -> ForeignPlan:
    return fit_foreign_to_capacity(
        plan,
        used_pairs=len(dict.fromkeys(symbols)) + len(SESSION_MARKETS),
        capacity=MAX_PAIRS_PER_CONNECTION * MAX_CONNECTIONS,
    )


def _run_universe(args: argparse.Namespace) -> int:
    exchanges = validate_exchanges(args.exchanges)
    settings = Settings.from_env()
    with connect(settings) as conn:
        symbols = load_universe(conn, exchanges)
        foreign = _fit_foreign(
            foreign_plan(symbols, load_instruments(conn), args.foreign_exchanges), symbols
        )
    connections = check_budget(
        symbols,
        max_pairs=MAX_PAIRS_PER_CONNECTION,
        max_connections=MAX_CONNECTIONS,
        session_channels=len(SESSION_MARKETS),
        foreign_symbols=foreign.stream,
    )
    print(",".join((*CONTINUOUS_FUTURES_ALIASES, *symbols)))
    print(f"{len(symbols)} symbols, {connections} connections", file=sys.stderr)
    return EXIT_SUCCESS


def _apply_source_override(settings: Settings, source: HistoricalSourceName | None) -> Settings:
    if source is None:
        return settings
    return replace(settings, historical_source=source)


def _parse_exchanges(raw: list[str] | None) -> list[Exchange] | None:
    if raw is None:
        return None
    valid = set(get_args(Exchange))
    invalid = [name for name in raw if name not in valid]
    if invalid:
        raise ValueError(f"unknown exchanges {invalid}; choose from {sorted(valid)}")
    return cast(list[Exchange], raw)


def _summarize(report: IngestReport | RefreshReport) -> str:
    errors = sum(1 for issue in report.issues if issue.severity == "error")
    warnings = len(report.issues) - errors
    lines = [
        f"symbols ok: {report.symbols_ok}",
        f"bars written: {report.bars_written}",
        f"quality issues: {errors} errors, {warnings} warnings",
    ]
    if report.symbols_empty:
        lines.append(f"empty: {', '.join(report.symbols_empty)}")
    if report.symbols_failed:
        lines.append(f"failed: {', '.join(report.symbols_failed)}")
    return "\n".join(lines)


def _summarize_refresh(report: RefreshReport) -> str:
    lines = [
        _summarize(report),
        f"raw captured: {report.raw_captured}",
        f"adjusted: {', '.join(report.adjusted) or 'none'}",
    ]
    if report.adjusted:
        lines.append(
            f"{', '.join(report.adjusted)} changed history; "
            "run gemtrade-data compute-indicators to recompute their indicators"
        )
    return "\n".join(lines)


def _seed_instruments(conn: psycopg.Connection, source: HistoricalSource) -> JobOutcome:
    return run_job(
        conn,
        "seed_instruments",
        "all",
        lambda: seed_instruments(conn, source),
    )


def _seed_derivatives(
    conn: psycopg.Connection, catalog: DerivativesCatalogSource, args: argparse.Namespace
) -> JobOutcome:
    outcome = run_job(
        conn,
        "seed_derivatives",
        "all",
        lambda: seed_derivatives(conn, catalog, today=vn_today(), cw_file=args.cw_file),
    )
    print(f"seed-derivatives: {outcome.detail}")
    return outcome


def _seed_groups(conn: psycopg.Connection, catalog: DerivativesCatalogSource) -> JobOutcome:
    outcome = run_job(conn, "seed_groups", "all", lambda: seed_groups(conn, catalog))
    print(f"seed-groups: {outcome.detail}")
    return outcome


def _seed_reference(
    conn: psycopg.Connection, settings: Settings, args: argparse.Namespace
) -> JobOutcome:
    trading_date = args.date or vn_today()
    secdefs = build_secdefs(settings)
    outcome = run_job(
        conn,
        "seed_reference",
        trading_date.isoformat(),
        lambda: seed_reference(conn, secdefs, trading_date=trading_date, symbols=args.symbols),
    )
    print(f"seed-reference: {outcome.rows} rows, {outcome.detail}")
    return outcome


def _build_calendar(
    conn: psycopg.Connection, source: HistoricalSource, args: argparse.Namespace
) -> JobOutcome:
    end = args.end or vn_today()
    return run_job(
        conn,
        "build_calendar",
        f"{args.start}..{end}",
        lambda: rebuild_calendar(conn, source, start=args.start, end=end),
    )


def _build_calendar_us(conn: psycopg.Connection, args: argparse.Namespace) -> JobOutcome:
    default_start, default_end = default_us_calendar_window()
    start = args.start or default_start
    end = args.end or default_end
    outcome = run_job(
        conn,
        US_CALENDAR_JOB_NAME,
        f"{start}..{end}",
        lambda: sync_us_calendar(conn, start=start, end=end),
    )
    print(f"build-calendar (us): {outcome.status}, {outcome.rows} rows, {outcome.detail}")
    return outcome


def _build_calendar_international(conn: psycopg.Connection, args: argparse.Namespace) -> JobOutcome:
    market = args.market
    default_start, default_end = default_market_calendar_window(market)
    start = args.start or default_start
    end = args.end or default_end
    outcome = run_job(
        conn,
        f"build_calendar_{market}",
        f"{start}..{end}",
        lambda: sync_market_calendar(conn, market, start=start, end=end),
    )
    print(f"build-calendar ({market}): {outcome.status}, {outcome.rows} rows, {outcome.detail}")
    return outcome


def _seed_international(conn: psycopg.Connection, args: argparse.Namespace) -> JobOutcome:
    outcome = run_job(
        conn,
        f"seed_international_{args.market}",
        args.market,
        lambda: seed_international(conn, market=args.market, csv_path=args.csv),
    )
    print(
        f"seed-international ({args.market}): {outcome.status}, {outcome.rows} rows, "
        f"{outcome.detail}"
    )
    return outcome


def _sync_international_daily(conn: psycopg.Connection, args: argparse.Namespace) -> JobOutcome:
    now = datetime.now(UTC)
    with httpx.Client(timeout=20.0) as http_client:
        yahoo = YahooClient(http_client)
        outcome = run_job(
            conn,
            international_daily_job_name(args.market),
            now.date().isoformat(),
            lambda: sync_international_daily(
                conn, market=args.market, yahoo=yahoo, now=now, symbols=args.symbols
            ),
        )
    print(
        f"sync-international-daily ({args.market}): {outcome.status}, {outcome.rows} rows, "
        f"{outcome.detail}"
    )
    return outcome


def _sync_us_daily(conn: psycopg.Connection, args: argparse.Namespace) -> JobOutcome:
    now = datetime.now(UTC)
    alpaca = build_optional_alpaca_client()
    with httpx.Client(timeout=20.0) as http_client:
        yahoo = YahooClient(http_client)
        outcome = run_job(
            conn,
            US_DAILY_JOB_NAME,
            now.date().isoformat(),
            lambda: sync_us_daily(
                conn,
                yahoo=yahoo,
                now=now,
                symbols=args.symbols,
                alpaca_client=alpaca,
            ),
        )
    print(f"sync-us-daily: {outcome.status}, {outcome.rows} rows, {outcome.detail}")
    return outcome


def _ingest_daily(
    conn: psycopg.Connection,
    source: HistoricalSource,
    settings: Settings,
    args: argparse.Namespace,
    run_id: str,
) -> JobOutcome:
    end = args.end or vn_today()

    def ingest() -> JobOutcome:
        instruments = load_selected_instruments(
            conn, args.symbols, _parse_exchanges(args.exchanges)
        )
        report = ingest_daily(
            conn,
            source,
            BronzeWriter(settings.bronze_uri, settings.storage_options()),
            instruments,
            args.start,
            end,
            run_id=run_id,
            incremental=args.incremental,
            delay_sec=settings.source_delay_sec,
        )
        print(_summarize(report))
        return JobOutcome(
            rows=report.bars_written,
            status=report_status(report),
            detail={
                "symbols_ok": report.symbols_ok,
                "symbols_failed": report.symbols_failed,
                "symbols_empty": report.symbols_empty,
                "issues": len(report.issues),
                "failures": report.failures,
            },
        )

    return run_job(conn, "ingest_daily", f"{args.start}..{end}", ingest)


def _refresh_daily(
    conn: psycopg.Connection,
    source: HistoricalSource,
    settings: Settings,
    args: argparse.Namespace,
    run_id: str,
) -> JobOutcome:
    def refresh() -> JobOutcome:
        report = run_refresh(
            conn,
            source,
            settings,
            run_id=run_id,
            now=lambda: datetime.now(VN_TIMEZONE),
            symbols=args.symbols,
            exchanges=_parse_exchanges(args.exchanges),
        )
        print(_summarize_refresh(report))
        return refresh_outcome(report)

    return run_job(conn, "refresh_daily", vn_today().isoformat(), refresh)


def _compute_indicators(conn: psycopg.Connection, args: argparse.Namespace) -> JobOutcome:
    partition = ",".join(args.symbols) if args.symbols else "all"
    return run_job(
        conn,
        "compute_indicators",
        partition,
        lambda: compute_indicators(conn, symbols=args.symbols),
    )


def _futures_daily_bars(conn: psycopg.Connection, args: argparse.Namespace) -> JobOutcome:
    trading_date = args.date or vn_today()
    outcome = run_job(
        conn,
        "futures_daily_bars",
        trading_date.isoformat(),
        lambda: futures_daily_bars(conn, trading_date=trading_date),
    )
    print(f"futures-daily-bars: {outcome.rows} rows, {outcome.detail}")
    return outcome


def _evaluate_alerts(conn: psycopg.Connection, args: argparse.Namespace) -> JobOutcome:
    now = datetime.now(VN_TIMEZONE)
    trading_date = args.date or now.date()
    client = redis.Redis.from_url(
        os.environ.get("VALKEY_URL", DEFAULT_VALKEY_URL), decode_responses=True
    )
    try:
        outcome = run_job(
            conn,
            "alerts_1d",
            trading_date.isoformat(),
            lambda: evaluate_alerts_1d(
                conn,
                trading_date=trading_date,
                now=now,
                publish=build_user_notifier(client),
            ),
        )
    finally:
        client.close()
    print(f"evaluate-alerts: {outcome.rows} fired, {outcome.detail}")
    return outcome


def _international_nav(conn: psycopg.Connection, args: argparse.Namespace) -> JobOutcome:
    nav_date = args.date or datetime.now(UTC).date()
    outcome = run_job(
        conn,
        "international_portfolio_nav",
        nav_date.isoformat(),
        lambda: compute_international_nav(conn, nav_date),
    )
    print(f"international-nav: {outcome.status}, {outcome.rows} rows, {outcome.detail}")
    return outcome


def _portfolio_nav(conn: psycopg.Connection, args: argparse.Namespace) -> JobOutcome:
    trading_date = args.date or vn_today()
    outcome = run_job(
        conn,
        "portfolio_nav",
        trading_date.isoformat(),
        lambda: compute_portfolio_nav(conn, trading_date),
    )
    print(f"portfolio-nav: {outcome.status}, {outcome.rows} rows, {outcome.detail}")
    return outcome


def _season_standings(conn: psycopg.Connection, args: argparse.Namespace) -> JobOutcome:
    if args.market != "vn":
        if args.date is not None:
            raise SystemExit(
                "--date works for --market vn only: others use the last closed session"
            )
        outcome = run_market_seasons(
            conn, market=args.market, now=datetime.now(UTC), record=run_job
        )
        print(f"season-standings {args.market}: {outcome.status}, {outcome.detail}")
        return outcome
    trading_date = args.date or vn_today()
    outcome = run_job(
        conn,
        "season_standings",
        trading_date.isoformat(),
        lambda: compute_season_standings(conn, trading_date),
    )
    print(f"season-standings: {outcome.status}, {outcome.rows} rows, {outcome.detail}")
    return outcome


def _news_fetch(conn: psycopg.Connection) -> JobOutcome:
    now = datetime.now(UTC)
    with httpx.Client() as client:
        outcome = run_job(
            conn,
            NEWS_FETCH_JOB_NAME,
            now.isoformat(timespec="minutes"),
            lambda: fetch_news(conn, client=client, now=now),
        )
    print(f"news-fetch: {outcome.status}, {outcome.rows} rows, {outcome.detail}")
    return outcome


def _news_purge(conn: psycopg.Connection) -> JobOutcome:
    now = datetime.now(UTC)
    outcome = run_job(
        conn, NEWS_RETENTION_JOB_NAME, now.date().isoformat(), lambda: purge_news(conn, now=now)
    )
    print(f"news-purge: {outcome.status}, {outcome.rows} rows, {outcome.detail}")
    return outcome


def _volume_profile(conn: psycopg.Connection, args: argparse.Namespace) -> JobOutcome:
    trading_date = args.date or vn_today()
    outcome = run_job(
        conn,
        VOLUME_PROFILE_JOB_NAME,
        trading_date.isoformat(),
        lambda: compute_volume_profiles(conn, trading_date),
    )
    print(f"volume-profile: {outcome.status}, {outcome.rows} rows, {outcome.detail}")
    return outcome


def _import_corporate_actions(conn: psycopg.Connection, args: argparse.Namespace) -> JobOutcome:
    observations = read_corporate_actions(args.file)

    def _work() -> JobOutcome:
        symbols = sorted({row.symbol for row in observations})
        foreign = conn.execute(
            "SELECT symbol FROM instruments WHERE market <> 'vn' AND symbol = ANY(%s)",
            (symbols,),
        ).fetchall()
        excluded = {row[0] for row in foreign}
        if excluded:
            _LOGGER.warning("Skipping non-VN corporate actions for %s", sorted(excluded))
        vn_rows = [row for row in observations if row.symbol not in excluded]
        upsert_observations(conn, vn_rows)
        keys = [(o.symbol, o.kind, o.ex_date) for o in vn_rows]
        return reconcile_corporate_actions(conn, keys)

    return run_job(conn, "import_corporate_actions", str(args.file), _work)


def _corporate_actions(
    conn: psycopg.Connection, settings: Settings, args: argparse.Namespace
) -> JobOutcome:
    today = vn_today()
    if args.ca_command == "postcheck":
        return run_job(
            conn,
            "corporate_actions_postcheck",
            today.isoformat(),
            lambda: postcheck_corporate_actions(conn, today=today),
        )
    lookback = (today - args.since).days if args.since is not None else 30
    sources: Sequence[CorporateEventSource] = [
        DnseEvents(build_dnse_client(settings)),
    ]
    return run_job(
        conn,
        "corporate_actions_sync",
        today.isoformat(),
        lambda: sync_corporate_actions(conn, sources, today=today, lookback_days=lookback),
    )


def _sync_foreign_flows(
    conn: psycopg.Connection, settings: Settings, args: argparse.Namespace
) -> JobOutcome:
    day = args.date or vn_today()
    start = args.backfill_from

    def sync() -> JobOutcome:
        fetch = build_foreign_fetch(settings)
        if start is not None:
            return backfill_foreign_flows(
                conn, fetch=fetch, start=start, end=day, symbols=args.symbols
            )
        return sync_foreign_flows(conn, fetch=fetch, day=day, symbols=args.symbols)

    partition = f"{start}..{day}" if start is not None else day.isoformat()
    outcome = run_job(conn, FOREIGN_JOB_NAME, partition, sync)
    print(f"sync-foreign-flows: {outcome.status}, {outcome.rows} rows, {outcome.detail}")
    return outcome


def _sync_financials(
    conn: psycopg.Connection,
    settings: Settings,
    args: argparse.Namespace,
    run_id: str,
) -> JobOutcome:
    bronze = BronzeWriter(settings.bronze_uri, settings.storage_options())
    with (
        httpx.Client(timeout=30.0) as http_client,
        open_ssi_shares_lookup(settings) as ssi_shares,
    ):
        source = VietcapFinancials(http_client)
        outcome = sync_financials(
            conn,
            source,
            bronze,
            SyncOptions(
                max_symbols=args.max_symbols,
                symbols=args.symbols,
                run_id=run_id,
                ssi_shares=ssi_shares,
            ),
        )
    print(f"sync-financials: {outcome.status}, {outcome.rows} rows, {outcome.detail}")
    return outcome


def _export_gold(conn: psycopg.Connection, settings: Settings) -> JobOutcome:
    outcome = run_job(
        conn,
        "gold_parquet",
        vn_today().isoformat(),
        lambda: export_gold_parquet(conn, settings),
    )
    print(f"export-gold: {outcome.status}, {outcome.rows} rows, {outcome.detail}")
    return outcome


def _run(
    args: argparse.Namespace,
    settings: Settings,
    build: Callable[[Settings], HistoricalSource],
    run_id: str,
    build_catalog: Callable[[Settings], DerivativesCatalogSource],
) -> JobOutcome:
    if args.command == "build-screener":
        outcome = build_screener(settings)
        print(f"build-screener: {outcome.status}, {outcome.rows} rows, {outcome.detail}")
        return outcome
    conn = connect(settings)
    try:
        if args.command == "sync-foreign-flows":
            return _sync_foreign_flows(conn, settings, args)
        if args.command == "sync-financials":
            return _sync_financials(conn, settings, args, run_id)
        if args.command == "import-corporate-actions":
            return _import_corporate_actions(conn, args)
        if args.command == "corporate-actions":
            return _corporate_actions(conn, settings, args)
        if args.command == "seed-derivatives":
            return _seed_derivatives(conn, build_catalog(settings), args)
        if args.command == "seed-groups":
            return _seed_groups(conn, build_catalog(settings))
        if args.command == "seed-reference":
            return _seed_reference(conn, settings, args)
        if args.command == "compute-indicators":
            # Reads only the database, so no source credentials are required.
            return _compute_indicators(conn, args)
        if args.command == "futures-daily-bars":
            # Reads only the database, so no source credentials are required.
            return _futures_daily_bars(conn, args)
        if args.command == "evaluate-alerts":
            # Reads only the database, so no source credentials are required.
            return _evaluate_alerts(conn, args)
        if args.command == "portfolio-nav":
            # Reads only the database, so no source credentials are required.
            return _portfolio_nav(conn, args)
        if args.command == "international-nav":
            return _international_nav(conn, args)
        if args.command == "season-standings":
            # Reads only the database, so no source credentials are required.
            return _season_standings(conn, args)
        if args.command == "news-fetch":
            # Public RSS feeds only: no source credentials are required.
            return _news_fetch(conn)
        if args.command == "news-purge":
            return _news_purge(conn)
        if args.command == "volume-profile":
            # Reads only the database, so no source credentials are required.
            return _volume_profile(conn, args)
        if args.command == "export-gold":
            # Reads only the database, so no source credentials are required.
            return _export_gold(conn, settings)
        if args.command == "build-calendar" and args.market == "us":
            return _build_calendar_us(conn, args)
        if args.command == "build-calendar" and args.market != "vn":
            return _build_calendar_international(conn, args)
        if args.command == "seed-international":
            return _seed_international(conn, args)
        if args.command == "sync-us-daily":
            return _sync_us_daily(conn, args)
        if args.command == "sync-international-daily":
            return _sync_international_daily(conn, args)
        source = build(settings)
        if args.command == "seed-instruments":
            return _seed_instruments(conn, source)
        if args.command == "build-calendar":
            return _build_calendar(conn, source, args)
        if args.command == "refresh-daily":
            return _refresh_daily(conn, source, settings, args, run_id)
        return _ingest_daily(conn, source, settings, args, run_id)
    finally:
        conn.close()


def main(
    argv: Sequence[str] | None = None,
    source_factory: Callable[[Settings], HistoricalSource] | None = None,
    catalog_factory: Callable[[Settings], DerivativesCatalogSource] | None = None,
) -> int:
    args = _parse_args(argv)
    if args.command == "md":
        try:
            return _run_md(args)
        except Exception as exc:
            print(f"md {args.md_command} failed: {exc}", file=sys.stderr)
            return EXIT_FAILED
    if args.command == "ingest":
        try:
            return _run_ingest(args)
        except Exception as exc:
            print(f"ingest failed: {exc}", file=sys.stderr)
            return EXIT_FAILED
    if args.command == "ingest-us":
        try:
            return _run_ingest_us(args)
        except Exception as exc:
            print(f"ingest-us failed: {exc}", file=sys.stderr)
            return EXIT_FAILED
    if args.command == "ingest-intl":
        try:
            return _run_ingest_intl(args)
        except Exception as exc:
            print(f"ingest-intl failed: {exc}", file=sys.stderr)
            return EXIT_FAILED
    if args.command == "replay-us":
        try:
            return _run_replay_us(args)
        except Exception as exc:
            print(f"replay-us failed: {exc}", file=sys.stderr)
            return EXIT_FAILED
    if args.command == "archive":
        try:
            return _run_archive(args)
        except Exception as exc:
            print(f"archive failed: {exc!r}", file=sys.stderr)
            return EXIT_FAILED
    if args.command == "process":
        try:
            return _run_process(args)
        except Exception as exc:
            print(f"process failed: {exc!r}", file=sys.stderr)
            return EXIT_FAILED
    if args.command == "universe":
        try:
            return _run_universe(args)
        except Exception as exc:
            print(f"universe failed: {exc}", file=sys.stderr)
            return EXIT_FAILED
    if args.command == "backtest-worker":
        try:
            return _run_backtest_worker(args)
        except Exception as exc:
            print(f"backtest-worker failed: {exc!r}", file=sys.stderr)
            return EXIT_FAILED
    try:
        settings = _apply_source_override(Settings.from_env(), args.source)
        build = source_factory or build_source
        outcome = _run(
            args, settings, build, uuid.uuid4().hex, catalog_factory or build_dnse_catalog
        )
    except PortfolioNavDateError as exc:
        print(f"{args.command} failed: {exc}", file=sys.stderr)
        return EXIT_FAILED
    except Exception as exc:
        print(f"{args.command} failed: {exc!r}", file=sys.stderr)
        return EXIT_FAILED
    if outcome.status == "failed":
        return EXIT_FAILED
    return EXIT_PARTIAL if outcome.status == "partial" else EXIT_SUCCESS
