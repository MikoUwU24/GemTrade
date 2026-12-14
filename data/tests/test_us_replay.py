from __future__ import annotations

import json
import os
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path

import psycopg
import pytest
import redis
from conftest import DEFAULT_TEST_VALKEY_US_URL, seed_us_symbol

from gemtrade_data import cli
from gemtrade_data.contracts._generated import BarEvent, Quote
from gemtrade_data.international.alpaca_stream import PgRealtimeBarsStore, publish_1m_bars
from gemtrade_data.international.delayed_poller import BARS_15M_STREAM, bar15_channel
from gemtrade_data.international.freshness import Freshness
from gemtrade_data.international.fx_poller import FxRatesRepo
from gemtrade_data.international.us_bars_repo import UsBarsRepo
from gemtrade_data.international.us_replay import UsReplayFixture, load_fixture, replay_us
from gemtrade_data.realtime.bars_repo import Bar1mRow, bar_channel
from gemtrade_data.realtime.processor import BARS_STREAM

DEMO_FIXTURE = Path(__file__).parent / "fixtures" / "us_replay_session.json"
OPEN = datetime(2026, 12, 11, 14, 30, tzinfo=UTC)
SESSION_1M_BARS = 390
SESSION_15M_BARS = 26


def _tiny_fixture() -> UsReplayFixture:
    return UsReplayFixture.model_validate(
        {
            "version": 1,
            "bars_1m": [
                {
                    "sym": "AAPL.US",
                    "ts": "2030-01-02T14:31:00Z",
                    "open": 33900,
                    "high": 33950,
                    "low": 33880,
                    "close": 33920,
                    "volume": 1000,
                },
                {
                    "sym": "AAPL.US",
                    "ts": "2030-01-02T14:30:00Z",
                    "open": 33850,
                    "high": 33910,
                    "low": 33800,
                    "close": 33900,
                    "volume": 2000,
                },
            ],
            "bars_15m": [
                {
                    "sym": "MSFT.US",
                    "ts": "2030-01-02T14:30:00Z",
                    "open": 48500,
                    "high": 48650,
                    "low": 48400,
                    "close": 48600,
                    "volume": 40000,
                },
                {
                    "sym": "MSFT.US",
                    "ts": "2030-01-02T14:45:00Z",
                    "open": 48600,
                    "high": 48700,
                    "low": 48550,
                    "close": 48650,
                    "volume": 30000,
                },
            ],
            "fx_rates": [
                {"pair": "EURUSD", "ts": "2030-01-02T14:30:00Z", "rate": "1.0850"},
            ],
        }
    )


def test_demo_fixture_is_one_full_session() -> None:
    fixture = load_fixture(DEMO_FIXTURE)

    assert len(fixture.bars_1m) == SESSION_1M_BARS
    assert {bar.sym for bar in fixture.bars_1m} == {"AAPL.US"}
    assert len(fixture.bars_15m) == SESSION_15M_BARS
    assert {bar.sym for bar in fixture.bars_15m} == {"MSFT.US"}
    assert fixture.bars_1m[0].ts == OPEN
    assert fixture.bars_1m[-1].ts == OPEN + timedelta(minutes=SESSION_1M_BARS - 1)
    assert {rate.pair for rate in fixture.fx_rates} == {"EURUSD", "GBPUSD", "USDJPY"}


def test_fixture_rejects_non_us_symbol_and_naive_timestamp() -> None:
    bar = {
        "sym": "FPT",
        "ts": "2030-01-02T14:30:00Z",
        "open": 1,
        "high": 1,
        "low": 1,
        "close": 1,
        "volume": 0,
    }
    with pytest.raises(ValueError, match=r"not a \.US symbol"):
        UsReplayFixture.model_validate({"version": 1, "bars_1m": [bar]})
    naive = {**bar, "sym": "AAPL.US", "ts": "2030-01-02T14:30:00"}
    with pytest.raises(ValueError, match="UTC offset"):
        UsReplayFixture.model_validate({"version": 1, "bars_1m": [naive]})


@pytest.mark.redis
def test_replay_writes_the_streams_and_keys_ingest_us_writes(valkey_us: redis.Redis) -> None:
    pubsub = valkey_us.pubsub()
    pubsub.subscribe(bar_channel("AAPL.US"), bar15_channel("MSFT.US"))
    pubsub.get_message(timeout=2)
    pubsub.get_message(timeout=2)

    report = replay_us(_tiny_fixture(), valkey=valkey_us, freshness=Freshness(valkey_us))

    assert (report.bars_1m, report.bars_15m, report.fx_rates) == (2, 2, 0)
    entries_1m = valkey_us.xrange(BARS_STREAM)
    assert [fields["sym"] for _, fields in entries_1m] == ["AAPL.US", "AAPL.US"]
    first_start_ms = int(datetime(2030, 1, 2, 14, 30, tzinfo=UTC).timestamp() * 1000)
    assert json.loads(entries_1m[0][1]["b"]) == [first_start_ms, 33850, 33910, 33800, 33900, 2000]
    assert entries_1m[0][1]["closed"] == "true"
    assert entries_1m[0][1]["v"] == "1"

    entries_15m = valkey_us.xrange(BARS_15M_STREAM)
    assert [json.loads(fields["b"])[0] for _, fields in entries_15m] == [
        first_start_ms,
        first_start_ms + 15 * 60 * 1000,
    ]

    assert BarEvent.model_validate_json(valkey_us.hget("bar1m:AAPL.US", "json") or "").closed
    delivered = {
        message["channel"]
        for message in (pubsub.get_message(timeout=1.0) for _ in range(4))
        if message and message.get("type") == "message"
    }
    assert delivered == {bar_channel("AAPL.US"), bar15_channel("MSFT.US")}

    assert valkey_us.hgetall("fresh:AAPL.US") == {
        "class": "realtime",
        "asOf": "2030-01-02T14:32:00Z",
    }
    assert valkey_us.hgetall("fresh:MSFT.US") == {
        "class": "delayed",
        "asOf": "2030-01-02T15:00:00Z",
    }
    aapl_quote = Quote.model_validate_json(valkey_us.hget("quote:AAPL.US", "json") or "")
    assert (aapl_quote.px, aapl_quote.high, aapl_quote.low, aapl_quote.vol) == (
        33920,
        33950,
        33800,
        3000,
    )
    assert aapl_quote.ts == int(datetime(2030, 1, 2, 14, 32, tzinfo=UTC).timestamp() * 1000)


@pytest.mark.redis
def test_replay_1m_payload_equals_the_live_publisher(valkey_us: redis.Redis) -> None:
    fixture = _tiny_fixture()
    replay_us(fixture, valkey=valkey_us, freshness=Freshness(valkey_us))
    replayed = valkey_us.xrange(BARS_STREAM)
    valkey_us.flushdb()

    rows = [
        Bar1mRow(bar.sym, bar.ts, bar.open, bar.high, bar.low, bar.close, bar.volume)
        for bar in sorted(fixture.bars_1m, key=lambda item: item.ts)
    ]
    publish_1m_bars(valkey_us, rows)

    live = valkey_us.xrange(BARS_STREAM)
    assert [fields for _, fields in replayed] == [fields for _, fields in live]


@pytest.mark.db
@pytest.mark.redis
def test_replay_persists_bars_and_fx_rates(
    db_conn: psycopg.Connection, valkey_us: redis.Redis
) -> None:
    seed_us_symbol(db_conn)
    db_conn.execute(
        """
        INSERT INTO instruments (
          symbol, exchange, name, kind, price_scale, status, market, currency
        )
        VALUES ('MSFT.US', 'NASDAQ', 'Microsoft', 'stock', 2, 'listed', 'us', 'USD')
        ON CONFLICT (symbol) DO NOTHING
        """
    )

    report = replay_us(
        _tiny_fixture(),
        valkey=valkey_us,
        freshness=Freshness(valkey_us),
        bars_1m_store=PgRealtimeBarsStore(db_conn),
        delayed_store=UsBarsRepo(db_conn),
        fx_store=FxRatesRepo(db_conn),
    )

    assert report.fx_rates == 1
    assert db_conn.execute("SELECT count(*) FROM ohlcv_1m WHERE symbol = 'AAPL.US'").fetchone() == (
        2,
    )
    assert db_conn.execute(
        "SELECT count(*) FROM ohlcv_15m_delayed WHERE symbol = 'MSFT.US'"
    ).fetchone() == (2,)
    assert db_conn.execute("SELECT pair, rate, source FROM fx_rates").fetchall() == [
        ("EURUSD", Decimal("1.08500000"), "replay")
    ]


@pytest.mark.redis
def test_replay_us_cli_command_writes_valkey(
    valkey_us: redis.Redis, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv(
        "VALKEY_URL", os.environ.get("TEST_VALKEY_URL_US", DEFAULT_TEST_VALKEY_US_URL)
    )

    exit_code = cli.main(["replay-us", "--fixture", str(DEMO_FIXTURE), "--valkey-only"])

    assert exit_code == 0
    assert valkey_us.xlen(BARS_STREAM) == SESSION_1M_BARS
    assert valkey_us.xlen(BARS_15M_STREAM) == SESSION_15M_BARS
    assert "replayed 390 1m bars, 26 15m bars, 0 FX rates" in capsys.readouterr().out


def test_replay_us_cli_reports_a_bad_fixture(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    bad = tmp_path / "bad.json"
    bad.write_text('{"version": 2}', encoding="utf-8")

    assert cli.main(["replay-us", "--fixture", str(bad), "--valkey-only"]) == cli.EXIT_FAILED
    assert "replay-us failed" in capsys.readouterr().err
