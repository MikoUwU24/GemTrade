import datetime
import json
from collections.abc import Iterator

import psycopg
import pytest
import redis
from conftest import TRUNCATE_SQL
from test_processor import MINUTE, T0, _processor, _run_until_idle, _seed, _tick

from gemtrade_data.contracts._generated import Side, Tick
from gemtrade_data.marketdata.bus import TickBus
from gemtrade_data.marketdata.clock import ReplayClock
from gemtrade_data.realtime.processor import PgProcessorStore, Processor

pytestmark = [pytest.mark.redis, pytest.mark.db]
KEY = "trades:FPT:2026-11-24"
TTL_SECONDS = 345_600


@pytest.fixture
def processor(valkey: redis.Redis, db_conn: psycopg.Connection) -> Iterator[Processor]:
    _seed(db_conn)
    store = PgProcessorStore(lambda: db_conn)
    consumer = _processor(valkey, store, ReplayClock(), batch_size=500)
    try:
        yield consumer
    finally:
        consumer.close()
        db_conn.rollback()
        db_conn.execute(TRUNCATE_SQL)
        db_conn.commit()


def _feed(valkey: redis.Redis, processor: Processor, ticks: list[Tick]) -> None:
    TickBus(valkey).publish_ticks(ticks)
    _run_until_idle(processor)


def test_list_is_trimmed_newest_first_with_ttl(valkey: redis.Redis, processor: Processor) -> None:
    ticks = [_tick("FPT", T0 + index, 47_600 + index) for index in range(520)]
    _feed(valkey, processor, ticks)
    assert valkey.llen(KEY) == 500
    assert json.loads(valkey.lindex(KEY, 0)) == [T0 + 519, 48_119, 10, "B"]
    assert json.loads(valkey.lindex(KEY, -1)) == [T0 + 20, 47_620, 10, "B"]
    assert TTL_SECONDS - 10 <= valkey.ttl(KEY) <= TTL_SECONDS
    assert valkey.xpending("md:ticks", "processor")["pending"] == 0


def test_zero_volume_and_index_ticks_are_not_trades_and_unknown_side_is_preserved(
    valkey: redis.Redis, processor: Processor
) -> None:
    unknown = _tick("FPT", T0, 47_600).model_copy(update={"side": Side.U})
    sold = _tick("FPT", T0 + 2, 47_550).model_copy(update={"side": Side.S})
    _feed(
        valkey,
        processor,
        [
            unknown,
            _tick("VNINDEX", T0, 125_000, 0),
            _tick("VNINDEX", T0 + 1, 125_100, 3_000),
            _tick("FPT", T0 + 1, 47_600, 0),
            sold,
        ],
    )
    assert valkey.exists("trades:VNINDEX:2026-11-24") == 0
    assert [json.loads(item) for item in valkey.lrange(KEY, 0, -1)] == [
        [T0 + 2, 47_550, 10, "S"],
        [T0, 47_600, 10, "U"],
    ]


def test_vietnam_midnight_keeps_previous_session_in_a_separate_list(
    valkey: redis.Redis, processor: Processor
) -> None:
    midnight = int(datetime.datetime(2026, 11, 24, 17, tzinfo=datetime.UTC).timestamp() * 1000)
    _feed(valkey, processor, [_tick("FPT", midnight - 1, 47_600), _tick("FPT", midnight, 47_650)])
    assert valkey.llen(KEY) == 1
    assert json.loads(valkey.lindex(KEY, 0)) == [midnight - 1, 47_600, 10, "B"]
    today = "trades:FPT:2026-11-25"
    assert valkey.llen(today) == 1
    assert json.loads(valkey.lindex(today, 0)) == [midnight, 47_650, 10, "B"]


def test_replay_rewind_clears_stored_and_queued_trades_only_for_that_symbol(
    valkey: redis.Redis, processor: Processor
) -> None:
    later = T0 + 2 * MINUTE
    _feed(valkey, processor, [_tick("FPT", later, 47_600), _tick("NEW", later, 30_000)])
    assert valkey.llen(KEY) == 1
    _feed(valkey, processor, [_tick("FPT", later + 1, 47_650), _tick("FPT", T0, 47_500)])
    assert [json.loads(item) for item in valkey.lrange(KEY, 0, -1)] == [[T0, 47_500, 10, "B"]]
    assert valkey.llen("trades:NEW:2026-11-24") == 1
