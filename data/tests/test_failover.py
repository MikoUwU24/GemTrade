import logging

import pytest

from gemtrade_data.realtime.failover import FailoverController, SwitchDecision

SECOND = 1000


def _controller(standby: str | None = "standby") -> FailoverController:
    return FailoverController("primary", standby)


def test_silence_just_under_threshold_does_not_switch() -> None:
    controller = _controller()
    controller.on_message("primary", 0)
    controller.on_message("standby", 29_000)
    assert controller.tick(29_999, True) is None
    assert controller.active == "primary"


def test_silence_at_threshold_switches() -> None:
    controller = _controller()
    controller.on_message("primary", 0)
    controller.on_message("standby", 29_000)
    assert controller.tick(30_000, True) == SwitchDecision("primary", "standby", "silence")
    assert controller.active == "standby"


def test_silence_outside_session_is_not_an_error() -> None:
    controller = _controller()
    controller.on_message("primary", 0)
    for now in range(0, 10 * 60 * SECOND, 10 * SECOND):
        assert controller.tick(now, False) is None
    assert controller.active == "primary"


def test_session_open_does_not_count_overnight_silence() -> None:
    controller = _controller()
    controller.on_message("primary", 0)
    controller.on_message("standby", 0)
    assert controller.tick(1_000_000, False) is None
    assert controller.tick(2_000_000, True) is None
    controller.on_message("primary", 2_020_000)
    controller.on_message("standby", 2_020_000)
    assert controller.tick(2_031_000, True) is None


def test_disconnect_in_session_switches_immediately() -> None:
    controller = _controller()
    controller.on_message("primary", 1_000)
    controller.on_message("standby", 1_000)
    controller.on_disconnect("primary", 2_000)
    assert controller.tick(2_000, True) == SwitchDecision("primary", "standby", "disconnect")


def test_disconnect_outside_session_switches_only_once_session_opens() -> None:
    controller = _controller()
    controller.on_disconnect("primary", 0)
    assert controller.tick(1_000, False) is None
    assert controller.tick(2_000, True) == SwitchDecision("primary", "standby", "disconnect")


def test_without_standby_logs_error_once_and_keeps_running(
    caplog: pytest.LogCaptureFixture,
) -> None:
    controller = _controller(standby=None)
    controller.on_message("primary", 0)
    with caplog.at_level(logging.ERROR):
        assert controller.tick(30_000, True) is None
        assert controller.tick(31_000, True) is None
    assert controller.active == "primary"
    assert len([r for r in caplog.records if r.levelno == logging.ERROR]) == 1


def test_switches_back_only_after_two_minutes_stable() -> None:
    controller = _controller()
    controller.on_message("primary", 0)
    controller.on_message("standby", 0)
    controller.on_disconnect("primary", 5_000)
    assert controller.tick(5_000, True) is not None
    controller.on_message("primary", 10_000)
    for now in range(10_000, 129_999, 1_000):
        controller.on_message("primary", now)
        controller.on_message("standby", now)
        assert controller.tick(now, True) is None
    controller.on_message("primary", 130_000)
    assert controller.tick(130_000, True) == SwitchDecision("standby", "primary", "recovered")


def test_flapping_primary_does_not_bounce_back_and_forth() -> None:
    """Review Focus 2: up 90 s, down 31 s, up again."""
    controller = _controller()
    decisions: list[SwitchDecision] = []

    def run(start_s: int, end_s: int, primary_alive: bool) -> None:
        for second in range(start_s, end_s):
            now = second * SECOND
            if primary_alive:
                controller.on_message("primary", now)
            controller.on_message("standby", now)
            decision = controller.tick(now, True)
            if decision:
                decisions.append(decision)

    run(0, 90, True)
    run(90, 121, False)
    assert [d.reason for d in decisions] == ["silence"]
    assert controller.active == "standby"

    run(121, 180, True)
    run(180, 212, False)
    run(212, 330, True)
    assert controller.active == "standby"
    assert len(decisions) == 1

    run(330, 340, True)
    assert controller.active == "primary"
    assert [d.reason for d in decisions] == ["silence", "recovered"]


def test_no_switching_outside_session_even_when_recovered() -> None:
    controller = _controller()
    controller.on_disconnect("primary", 0)
    assert controller.tick(0, True) is not None
    for now in range(1_000, 400_000, 1_000):
        controller.on_message("primary", now)
        controller.on_message("standby", now)
        assert controller.tick(now, False) is None
    assert controller.active == "standby"


def test_failed_standby_hands_back_to_healthy_primary() -> None:
    controller = _controller()
    controller.on_message("primary", 0)
    controller.on_disconnect("primary", 1_000)
    assert controller.tick(1_000, True) is not None
    controller.on_message("primary", 2_000)
    controller.on_disconnect("standby", 3_000)
    assert controller.tick(3_000, True) == SwitchDecision("standby", "primary", "disconnect")


def test_heartbeat_clears_a_disconnect_but_not_the_silence_clock() -> None:
    controller = FailoverController("primary", "standby", silence_ms=30_000)
    controller.on_message("primary", 0)
    controller.on_message("standby", 0)
    controller.on_disconnect("primary", 1_000)
    controller.on_heartbeat("primary", 2_000)
    assert controller.tick(2_000, in_session=True) is None  # reconnected, data seen 2 s ago
    controller.on_message("standby", 29_000)
    controller.on_heartbeat("primary", 29_000)
    decision = controller.tick(31_000, in_session=True)
    assert decision is not None and decision.to_source == "standby"


def test_single_shard_disconnect_does_not_failover_while_other_shards_deliver_messages() -> None:
    """One of N shards dropping calls on_disconnect, but another healthy shard's tick
    clears the flag before the next failover check so primary stays active."""
    controller = FailoverController("dnse", "rest_poll", silence_ms=30_000)
    controller.on_message("dnse", 0)
    controller.on_message("rest_poll", 0)
    controller.on_disconnect("dnse", 1_000)
    controller.on_message("dnse", 1_200)
    assert controller.tick(1_500, in_session=True) is None
    assert controller.active == "dnse"
    for now in range(5_000, 65_000, 5_000):
        controller.on_message("dnse", now)
        controller.on_message("rest_poll", now)
        assert controller.tick(now, in_session=True) is None
    assert controller.active == "dnse"
