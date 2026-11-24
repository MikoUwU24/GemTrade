import os
import signal
from collections.abc import Callable
from pathlib import Path

import pytest

from gemtrade_data import cli
from gemtrade_data.marketdata.clock import LiveClock, ReplayClock
from gemtrade_data.realtime.archiver import ArchiverOptions, TickArchiver
from gemtrade_data.realtime.processor import ProcessorDeps, ProcessorOptions


def _capture(monkeypatch: pytest.MonkeyPatch) -> list[tuple[ProcessorDeps, ProcessorOptions]]:
    calls: list[tuple[ProcessorDeps, ProcessorOptions]] = []
    monkeypatch.setenv("DATABASE_URL", "postgres://unused")
    monkeypatch.setattr(cli, "run_processor", lambda deps, options: calls.append((deps, options)))
    return calls


def test_process_defaults_to_live_clock(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = _capture(monkeypatch)
    assert cli.main(["process"]) == cli.EXIT_SUCCESS
    deps, options = calls[0]
    assert isinstance(deps.clock, LiveClock)
    assert options.consumer == "processor-1"


def test_process_replay_clock_and_consumer(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = _capture(monkeypatch)
    assert cli.main(["process", "--clock", "replay", "--consumer", "p2"]) == cli.EXIT_SUCCESS
    deps, options = calls[0]
    assert isinstance(deps.clock, ReplayClock)
    assert options.consumer == "p2"


def test_process_without_database_url_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DATABASE_URL", raising=False)
    assert cli.main(["process"]) == cli.EXIT_FAILED


def test_archive_needs_only_valkey_and_bronze_settings(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    calls: list[tuple[TickArchiver, ArchiverOptions]] = []
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setenv("BRONZE_URI", f"file://{tmp_path}")
    monkeypatch.setattr(
        cli,
        "run_archiver",
        lambda client, archiver, clock, options, should_stop: calls.append((archiver, options)),
    )
    assert cli.main(["archive", "--consumer", "a2"]) == cli.EXIT_SUCCESS
    assert calls[0][1].consumer == "a2"


def test_archive_rejects_object_store_bronze(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setenv("BRONZE_URI", "s3://bucket")
    assert cli.main(["archive"]) == cli.EXIT_FAILED


def test_archive_sigterm_requests_a_clean_stop(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    stops: list[bool] = []
    monkeypatch.setenv("BRONZE_URI", f"file://{tmp_path}")

    def fake_run(
        client: object,
        archiver: object,
        clock: object,
        options: object,
        should_stop: Callable[[], bool],
    ) -> None:
        stops.append(should_stop())
        os.kill(os.getpid(), signal.SIGTERM)
        stops.append(should_stop())

    monkeypatch.setattr(cli, "run_archiver", fake_run)
    before = signal.getsignal(signal.SIGTERM)
    assert cli.main(["archive"]) == cli.EXIT_SUCCESS
    assert stops == [False, True]
    assert signal.getsignal(signal.SIGTERM) == before
