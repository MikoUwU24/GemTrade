from test_processor_stale_quotes import (
    DAY_D_MINUS_6_TS,
    DAY_D_TS,
    _FakeClock,
    _FakeStore,
    _FakeValkey,
    _make_quote,
)

from gemtrade_data.realtime.processor import Processor, ProcessorDeps, ProcessorOptions


def test_vn_processor_ignores_us_state_on_restart_and_rollover() -> None:
    class IsolatedValkey(_FakeValkey):
        def hgetall(self, key: str | bytes) -> dict[str, str]:
            assert not str(key).endswith(".US"), f"VN processor touched {key}"
            return super().hgetall(key)

    cache = IsolatedValkey()
    old_quote = _make_quote("BRK.B.US", DAY_D_MINUS_6_TS, 51720)
    cache.hset("quote:BRK.B.US", mapping={"json": old_quote})
    cache.hset("bar1m:BRK.B.US", mapping={"json": "US-owned state"})
    clock = _FakeClock(DAY_D_TS)
    processor = Processor(
        ProcessorDeps(cache, _FakeStore(), clock, monotonic=lambda: 0.0),
        ProcessorOptions(block_ms=None),
    )
    try:
        processor.start()
        processor.step()
        clock.ts_ms += 24 * 60 * 60 * 1000
        processor.step()
    finally:
        processor.close()
    assert cache.hashes["quote:BRK.B.US"] == {"json": old_quote}
    assert cache.hashes["bar1m:BRK.B.US"] == {"json": "US-owned state"}
    assert cache.exists("quote:FPT")
