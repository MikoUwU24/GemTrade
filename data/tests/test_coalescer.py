from gemtrade_data.realtime.coalescer import Coalescer


def test_ten_offers_within_a_second_yield_only_the_latest() -> None:
    coalescer = Coalescer(min_interval_ms=1000)
    for index in range(10):
        coalescer.offer("q:FPT", f"payload-{index}", now_ms=index * 90)
    assert coalescer.due(now_ms=900) == [("q:FPT", "payload-9")]
    assert coalescer.due(now_ms=950) == []


def test_next_payload_waits_for_the_interval() -> None:
    coalescer = Coalescer(min_interval_ms=1000)
    coalescer.offer("q:FPT", "a", now_ms=0)
    assert coalescer.due(now_ms=0) == [("q:FPT", "a")]
    coalescer.offer("q:FPT", "b", now_ms=200)
    assert coalescer.due(now_ms=999) == []
    assert coalescer.due(now_ms=1000) == [("q:FPT", "b")]


def test_keys_are_rate_limited_independently() -> None:
    coalescer = Coalescer(min_interval_ms=1000)
    coalescer.offer("q:FPT", "fpt", now_ms=0)
    coalescer.offer("q:VNM", "vnm", now_ms=0)
    assert sorted(coalescer.due(now_ms=0)) == [("q:FPT", "fpt"), ("q:VNM", "vnm")]


def test_discard_drops_a_pending_payload() -> None:
    coalescer = Coalescer(min_interval_ms=1000)
    coalescer.offer("bar:FPT:1m", "a", now_ms=0)
    coalescer.due(now_ms=0)
    coalescer.offer("bar:FPT:1m", "stale", now_ms=100)
    coalescer.discard("bar:FPT:1m")
    assert coalescer.due(now_ms=5000) == []
