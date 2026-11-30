from __future__ import annotations

import datetime
from collections.abc import Iterator, Mapping, Sequence
from fnmatch import fnmatch
from typing import Any

from gemtrade_data.contracts._generated import Quote, Session
from gemtrade_data.realtime.bars_repo import Bar1mRow
from gemtrade_data.realtime.processor import (
    Processor,
    ProcessorDeps,
    ProcessorOptions,
)
from gemtrade_data.realtime.quote_book import PriceLimits
from gemtrade_data.realtime.reference_prices import InstrumentMeta

DAY_D = datetime.date(2026, 11, 30)
DAY_D_TS = int(datetime.datetime(2026, 11, 30, 2, 15, tzinfo=datetime.UTC).timestamp() * 1000)
DAY_D_MINUS_6_TS = int(
    datetime.datetime(2026, 11, 24, 7, 30, tzinfo=datetime.UTC).timestamp() * 1000
)


class _FakeClock:
    def __init__(self, ts_ms: int) -> None:
        self.ts_ms = ts_ms

    def now(self) -> datetime.datetime:
        return datetime.datetime.fromtimestamp(self.ts_ms / 1000, tz=datetime.UTC)

    def trading_date(self) -> datetime.date:
        return (self.now() + datetime.timedelta(hours=7)).date()


class _FakePubSub:
    def subscribe(self, *_channels: str) -> None:
        pass

    def get_message(self, timeout: float = 0.0) -> None:
        return None

    def close(self) -> None:
        pass


class _FakePipeline:
    def __init__(self, valkey: _FakeValkey) -> None:
        self._valkey = valkey
        self._ops: list[tuple[str, tuple[Any, ...], dict[str, Any]]] = []

    def hset(self, key: str, *args: Any, **kwargs: Any) -> _FakePipeline:
        self._ops.append(("hset", (key, *args), kwargs))
        return self

    def delete(self, *keys: str) -> _FakePipeline:
        self._ops.append(("delete", keys, {}))
        return self

    def publish(self, channel: str, payload: str) -> _FakePipeline:
        self._ops.append(("publish", (channel, payload), {}))
        return self

    def xack(self, *_args: Any) -> _FakePipeline:
        return self

    def execute(self) -> list[Any]:
        results: list[Any] = []
        for op, args, kwargs in self._ops:
            if op == "hset":
                results.append(self._valkey.hset(*args, **kwargs))
            elif op == "delete":
                results.append(self._valkey.delete(*args))
            elif op == "publish":
                results.append(1)
        self._ops.clear()
        return results


class _FakeValkey:
    def __init__(self) -> None:
        self.hashes: dict[str, dict[str, str]] = {}

    def pubsub(self) -> _FakePubSub:
        return _FakePubSub()

    def xgroup_create(self, *_args: Any, **_kwargs: Any) -> None:
        pass

    def xreadgroup(self, *_args: Any, **_kwargs: Any) -> list[Any]:
        return []

    def hgetall(self, key: str | bytes) -> dict[str, str]:
        name = key.decode() if isinstance(key, bytes) else key
        return dict(self.hashes.get(name, {}))

    def hset(
        self,
        key: str,
        field: str | None = None,
        value: str | None = None,
        mapping: Mapping[str, str] | None = None,
    ) -> int:
        bucket = self.hashes.setdefault(key, {})
        if mapping is not None:
            bucket.update(mapping)
            return len(mapping)
        assert field is not None and value is not None
        bucket[field] = value
        return 1

    def delete(self, *keys: str) -> int:
        removed = 0
        for key in keys:
            if key in self.hashes:
                del self.hashes[key]
                removed += 1
        return removed

    def exists(self, key: str) -> int:
        return 1 if key in self.hashes else 0

    def scan_iter(self, match: str = "*") -> Iterator[str]:
        return iter([key for key in list(self.hashes) if fnmatch(key, match)])

    def pipeline(self, transaction: bool = True) -> _FakePipeline:
        return _FakePipeline(self)


class _FakeStore:
    def __init__(self) -> None:
        self._instruments = {
            "FPT": InstrumentMeta("FPT", "stock", "HOSE", 0),
        }

    def load_instruments(self) -> Mapping[str, InstrumentMeta]:
        return self._instruments

    def load_price_limits(
        self,
        trading_date: datetime.date,
        instruments: Mapping[str, InstrumentMeta],
    ) -> Mapping[str, PriceLimits]:
        return {"FPT": PriceLimits(ref=125_000, ceil=133_700, floor=116_300)}

    def upsert_bars(self, rows: Sequence[Bar1mRow]) -> None:
        pass


def _make_quote(sym: str, ts: int, px: int) -> str:
    return Quote(
        v=1,
        sym=sym,
        ts=ts,
        px=px,
        ref=px,
        ceil=px,
        floor=px,
        open=px,
        high=px,
        low=px,
        chg=0,
        chgPct=0.0,
        vol=100,
        bid=[],
        ask=[],
        session=Session.CLOSED,
    ).model_dump_json()


def test_stale_unknown_quotes_from_prior_trading_date_are_cleared_on_new_day() -> None:
    valkey = _FakeValkey()
    # Two stale non-listed quotes from D-6 (e.g. replay leftovers / unknown aliases).
    valkey.hset("quote:VN30F1M", mapping={"json": _make_quote("VN30F1M", DAY_D_MINUS_6_TS, 15_000)})
    valkey.hset(
        "quote:41I1G9000", mapping={"json": _make_quote("41I1G9000", DAY_D_MINUS_6_TS, 15_100)}
    )
    # A non-listed quote from today (e.g. live crypto) must survive.
    valkey.hset(
        "quote:BINANCE:BTCUSDT",
        mapping={"json": _make_quote("BINANCE:BTCUSDT", DAY_D_TS, 90_000)},
    )
    # A listed instrument quote from D-6 gets overwritten with today's seed, keeping last_id.
    valkey.hset(
        "quote:FPT",
        mapping={"json": _make_quote("FPT", DAY_D_MINUS_6_TS, 120_000), "last_id": "100-0"},
    )

    clock = _FakeClock(DAY_D_TS)
    deps = ProcessorDeps(valkey, _FakeStore(), clock, monotonic=lambda: 0.0)  # type: ignore[arg-type]
    processor = Processor(deps, ProcessorOptions(block_ms=None))
    processor.start()
    processor.step()
    processor.close()

    assert not valkey.exists("quote:VN30F1M")
    assert not valkey.exists("quote:41I1G9000")
    assert valkey.exists("quote:BINANCE:BTCUSDT")
    assert valkey.exists("quote:FPT")
    fpt = Quote.model_validate_json(valkey.hgetall("quote:FPT")["json"])
    assert fpt.px == 125_000
    assert valkey.hgetall("quote:FPT")["last_id"] == "100-0"
