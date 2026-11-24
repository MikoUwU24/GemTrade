import json

import pytest
import redis
from conftest import handle_valkey_unreachable

from gemtrade_data.contracts._generated import ClockEvent, SessionEvent, SourceSwitchEvent, Tick
from gemtrade_data.marketdata.bus import BusFullError, TickBus

TICK = Tick(v=1, src="dnse", sym="FPT", ts=1763620215123, px=125300, vol=1500, side="B", seq=7)


class FullClient:
    def xadd(self, *args: object, **kwargs: object) -> str:
        raise redis.ResponseError("OOM command not allowed when used memory > 'maxmemory'.")

    def publish(self, *args: object, **kwargs: object) -> int:
        raise redis.ResponseError("OOM command not allowed when used memory > 'maxmemory'.")


def test_oom_becomes_bus_full_error() -> None:
    bus = TickBus(FullClient())  # type: ignore[arg-type]
    with pytest.raises(BusFullError, match=r"maxmemory.*md:ticks"):
        bus.publish_tick(TICK)


def test_other_response_errors_propagate() -> None:
    class Broken(FullClient):
        def xadd(self, *args: object, **kwargs: object) -> str:
            raise redis.ResponseError("WRONGTYPE")

    with pytest.raises(redis.ResponseError):
        TickBus(Broken()).publish_tick(TICK)  # type: ignore[arg-type]


@pytest.mark.redis
def test_publish_tick_writes_flat_fields(valkey: redis.Redis) -> None:
    entry_id = TickBus(valkey).publish_tick(TICK)
    [(found_id, fields)] = valkey.xrange("md:ticks")
    assert found_id == entry_id
    assert fields == {
        "v": "1", "src": "dnse", "sym": "FPT", "ts": "1763620215123",
        "px": "125300", "vol": "1500", "side": "B", "seq": "7",
    }  # fmt: skip


@pytest.mark.redis
def test_seq_omitted_when_absent(valkey: redis.Redis) -> None:
    TickBus(valkey).publish_tick(TICK.model_copy(update={"seq": None}))
    [(_, fields)] = valkey.xrange("md:ticks")
    assert "seq" not in fields


@pytest.mark.redis
def test_maxlen_trims_stream(valkey: redis.Redis) -> None:
    bus = TickBus(valkey, maxlen=5, approximate=False)
    for index in range(10):
        bus.publish_tick(TICK.model_copy(update={"seq": index}))
    assert valkey.xinfo_stream("md:ticks")["length"] == 5


@pytest.mark.redis
def test_publish_sys_sends_parseable_json(valkey: redis.Redis) -> None:
    pubsub = valkey.pubsub()
    pubsub.subscribe("sys:session")
    pubsub.get_message(timeout=2)  # subscribe confirmation
    bus = TickBus(valkey)
    session = SessionEvent(v=1, kind="session", market="HOSE", phase="CONT", ts=1000)
    assert bus.publish_sys(session) == 1
    bus.publish_sys(ClockEvent(v=1, kind="clock", ts=2000))
    first = pubsub.get_message(timeout=2)
    second = pubsub.get_message(timeout=2)
    assert first and SessionEvent.model_validate_json(first["data"]) == session
    assert second and ClockEvent.model_validate_json(second["data"]).ts == 2000


def test_unreachable_valkey_skips_by_default() -> None:
    with pytest.raises(pytest.skip.Exception):
        handle_valkey_unreachable(OSError("down"), {})


def test_unreachable_valkey_fails_when_required() -> None:
    with pytest.raises(pytest.fail.Exception):
        handle_valkey_unreachable(OSError("down"), {"REQUIRE_VALKEY": "1"})


def test_publish_tick_decodes_bytes_ids() -> None:
    class BytesClient(FullClient):
        def xadd(self, *args: object, **kwargs: object) -> bytes:  # type: ignore[override]
            return b"1-0"

    assert TickBus(BytesClient()).publish_tick(TICK) == "1-0"  # type: ignore[arg-type]


def test_publish_sys_serializes_source_switch_with_from_key() -> None:
    class Recorder:
        payload = ""

        def publish(self, channel: str, payload: str) -> int:
            self.payload = payload
            return 0

    recorder = Recorder()
    TickBus(recorder).publish_sys(  # type: ignore[arg-type]
        SourceSwitchEvent.model_validate(
            {"v": 1, "kind": "source_switch", "from": "dnse", "to": "rest_poll", "ts": 5}
        )
    )
    assert json.loads(recorder.payload) == {
        "v": 1,
        "kind": "source_switch",
        "from": "dnse",
        "to": "rest_poll",
        "ts": 5,
    }


@pytest.mark.redis
def test_publish_ticks_pipelines_in_order(valkey: redis.Redis) -> None:
    ticks = [TICK.model_copy(update={"seq": index}) for index in range(5)]
    entry_ids = TickBus(valkey).publish_ticks(ticks)
    stored = valkey.xrange("md:ticks")
    assert [entry_id for entry_id, _ in stored] == entry_ids
    assert [int(fields["seq"]) for _, fields in stored] == list(range(5))


def test_publish_ticks_turns_oom_into_bus_full_error() -> None:
    class FullPipeline:
        def xadd(self, *args: object, **kwargs: object) -> None:
            return None

        def execute(self) -> list[object]:
            raise redis.ResponseError("OOM command not allowed when used memory > 'maxmemory'.")

    class FullPipelineClient:
        def pipeline(self, transaction: bool) -> FullPipeline:
            return FullPipeline()

    with pytest.raises(BusFullError, match="maxmemory"):
        TickBus(FullPipelineClient()).publish_ticks([TICK, TICK])  # type: ignore[arg-type]
