import argparse
import sys
import uuid
from collections.abc import Callable, Sequence
from dataclasses import replace
from datetime import date, datetime
from typing import cast, get_args

import psycopg

from gemtrade_data.adapters.base import HistoricalSource
from gemtrade_data.adapters.registry import build_source
from gemtrade_data.bronze import BronzeWriter
from gemtrade_data.config import HistoricalSourceName, Settings
from gemtrade_data.db.connection import connect
from gemtrade_data.db.job_runs import JobOutcome, JobStatus, run_job
from gemtrade_data.db.repo import list_instruments, upsert_instruments
from gemtrade_data.domain import Exchange, InstrumentInfo
from gemtrade_data.jobs.calendar import build_calendar
from gemtrade_data.jobs.indicators_daily import compute_indicators_daily, to_outcome
from gemtrade_data.jobs.ingest_daily import (
    VN_TIMEZONE,
    IngestReport,
    ingest_daily,
    vn_today,
)
from gemtrade_data.jobs.refresh_daily import RefreshReport, refresh_daily

EXIT_SUCCESS = 0
EXIT_FAILED = 1
EXIT_PARTIAL = 2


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

    calendar = commands.add_parser("build-calendar")
    calendar.add_argument("--start", type=date.fromisoformat, required=True)
    calendar.add_argument("--end", type=date.fromisoformat, default=None)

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
    return parser.parse_args(argv)


def _apply_source_override(settings: Settings, source: HistoricalSourceName | None) -> Settings:
    if source is None:
        return settings
    return replace(settings, historical_source=source)


def _select_instruments(
    all_instruments: list[InstrumentInfo], symbols: list[str] | None
) -> list[InstrumentInfo]:
    if symbols is None:
        return all_instruments
    wanted = set(symbols)
    selected = [instrument for instrument in all_instruments if instrument.symbol in wanted]
    unknown = wanted - {instrument.symbol for instrument in selected}
    if unknown:
        raise ValueError(
            f"unknown symbols {sorted(unknown)}; run `gemtrade-data seed-instruments` first"
        )
    return selected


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


def _ingest_status(report: IngestReport | RefreshReport) -> JobStatus:
    if not report.symbols_failed:
        return "success"
    return "partial" if report.symbols_ok else "failed"


def _seed_instruments(conn: psycopg.Connection, source: HistoricalSource) -> JobOutcome:
    return run_job(
        conn,
        "seed_instruments",
        "all",
        lambda: JobOutcome(upsert_instruments(conn, source.list_instruments()), "success", {}),
    )


def _build_calendar(
    conn: psycopg.Connection, source: HistoricalSource, args: argparse.Namespace
) -> JobOutcome:
    end = args.end or vn_today()
    return run_job(
        conn,
        "build_calendar",
        f"{args.start}..{end}",
        lambda: build_calendar(conn, source, args.start, end),
    )


def _ingest_daily(
    conn: psycopg.Connection,
    source: HistoricalSource,
    settings: Settings,
    args: argparse.Namespace,
    run_id: str,
) -> JobOutcome:
    end = args.end or vn_today()

    def ingest() -> JobOutcome:
        instruments = _select_instruments(
            list_instruments(conn, _parse_exchanges(args.exchanges)), args.symbols
        )
        if not instruments:
            raise ValueError(
                "no instruments selected; run `gemtrade-data seed-instruments` first "
                "(or check --exchanges / --symbols)"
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
            status=_ingest_status(report),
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
        instruments = _select_instruments(
            list_instruments(conn, _parse_exchanges(args.exchanges)), args.symbols
        )
        if not instruments:
            raise ValueError(
                "no instruments selected; run `gemtrade-data seed-instruments` first "
                "(or check --exchanges / --symbols)"
            )
        report = refresh_daily(
            conn,
            source,
            BronzeWriter(settings.bronze_uri, settings.storage_options()),
            instruments,
            run_id=run_id,
            now=lambda: datetime.now(VN_TIMEZONE),
            delay_sec=settings.source_delay_sec,
        )
        print(_summarize_refresh(report))
        return JobOutcome(
            rows=report.bars_written,
            status=_ingest_status(report),
            detail={
                "symbols_ok": report.symbols_ok,
                "symbols_failed": report.symbols_failed,
                "symbols_empty": report.symbols_empty,
                "raw_captured": report.raw_captured,
                "adjusted": report.adjusted,
                "issues": len(report.issues),
                "failures": report.failures,
            },
        )

    return run_job(conn, "refresh_daily", vn_today().isoformat(), refresh)


def _compute_indicators(conn: psycopg.Connection, args: argparse.Namespace) -> JobOutcome:
    partition = ",".join(args.symbols) if args.symbols else "all"
    return run_job(
        conn,
        "compute_indicators",
        partition,
        lambda: to_outcome(compute_indicators_daily(conn, args.symbols)),
    )


def _run(
    args: argparse.Namespace,
    settings: Settings,
    build: Callable[[Settings], HistoricalSource],
    run_id: str,
) -> JobOutcome:
    conn = connect(settings)
    try:
        if args.command == "compute-indicators":
            # Reads only the database, so no source credentials are required.
            return _compute_indicators(conn, args)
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
) -> int:
    args = _parse_args(argv)
    try:
        settings = _apply_source_override(Settings.from_env(), args.source)
        build = source_factory or build_source
        outcome = _run(args, settings, build, uuid.uuid4().hex)
    except Exception as exc:
        print(f"{args.command} failed: {exc!r}", file=sys.stderr)
        return EXIT_FAILED
    if outcome.status == "failed":
        return EXIT_FAILED
    return EXIT_PARTIAL if outcome.status == "partial" else EXIT_SUCCESS
