import pytest

from gemtrade_data import cli
from gemtrade_data.marketdata.clock import LiveClock, ReplayClock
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
