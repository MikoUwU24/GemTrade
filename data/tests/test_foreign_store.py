import json
from pathlib import Path

import pytest
import redis

from gemtrade_data.realtime.dnse_foreign import map_foreign_row
from gemtrade_data.realtime.foreign_store import ForeignStore

pytestmark = pytest.mark.redis
FIXTURE = Path(__file__).parent / "fixtures" / "dnse" / "foreign_trading_fpt.json"
ROW = json.loads(FIXTURE.read_text(encoding="utf-8"))["foreigners"][0]


def test_older_and_equal_snapshots_are_ignored(valkey: redis.Redis) -> None:
    store = ForeignStore(valkey)
    newer = map_foreign_row(ROW)
    older = newer.model_copy(update={"ts": newer.ts - 1000, "buyVolume": 1})
    assert store.write(newer)
    assert not store.write(older)
    assert not store.write(older.model_copy(update={"ts": newer.ts}))
    assert store.read_many(["FPT", "VNM"]) == {"FPT": newer}
    assert json.loads(valkey.hget("foreign:FPT", "json")) == newer.model_dump()
    assert 0 < valkey.ttl("foreign:FPT") <= 345_600


def test_newer_overwrites_and_read_is_per_symbol(valkey: redis.Redis) -> None:
    store = ForeignStore(valkey)
    first = map_foreign_row(ROW)
    second = first.model_copy(update={"ts": first.ts + 1000, "netValue": -100})
    other = first.model_copy(update={"symbol": "VNM"})
    assert store.write(first) and store.write(other)
    assert store.write(second)
    assert store.read_many(["VNM", "FPT"]) == {"FPT": second, "VNM": other}
    assert store.read_many([]) == {}
