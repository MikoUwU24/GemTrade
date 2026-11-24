import logging
from dataclasses import dataclass
from typing import Literal

logger = logging.getLogger(__name__)

SwitchReason = Literal["silence", "disconnect", "recovered"]

DEFAULT_SILENCE_MS = 30_000
DEFAULT_RECOVER_MS = 120_000


@dataclass(frozen=True)
class SwitchDecision:
    from_source: str
    to_source: str
    reason: SwitchReason


@dataclass
class _Health:
    last_message_ms: int | None = None
    # Start of the current uninterrupted healthy stretch; None while the source is down.
    up_since_ms: int | None = None
    disconnected: bool = False


class FailoverController:
    """Active-standby switch decisions from message timing; no I/O and no clock reads.

    A source is down when it reported a disconnect or sent nothing for `silence_ms` of session
    time. The active source failing hands over to a healthy standby; once the primary has been
    healthy for `recover_ms` straight, control returns to it. Nothing switches outside a session.
    """

    def __init__(
        self,
        primary: str,
        standby: str | None,
        silence_ms: int = DEFAULT_SILENCE_MS,
        recover_ms: int = DEFAULT_RECOVER_MS,
    ) -> None:
        self.active = primary
        self._primary = primary
        self._standby = standby
        self._silence_ms = silence_ms
        self._recover_ms = recover_ms
        self._health = {name: _Health() for name in (primary, standby) if name is not None}
        self._first_tick_ms: int | None = None
        self._session_start_ms: int | None = None
        self._left_session = False
        self._stranded_logged = False

    def on_message(self, source: str, now_ms: int) -> None:
        health = self._health[source]
        health.last_message_ms = now_ms
        health.disconnected = False
        if health.up_since_ms is None:
            health.up_since_ms = now_ms

    def on_heartbeat(self, source: str, now_ms: int) -> None:
        """The connection is back, but only data resets the silence clock."""
        del now_ms
        self._health[source].disconnected = False

    def on_disconnect(self, source: str, now_ms: int) -> None:
        del now_ms  # the switch decision is made on the next tick, in-session only
        health = self._health[source]
        health.disconnected = True
        health.up_since_ms = None

    def tick(self, now_ms: int, in_session: bool) -> SwitchDecision | None:
        if self._first_tick_ms is None:
            self._first_tick_ms = now_ms
        if not in_session:
            self._left_session = True
            return None
        if self._left_session:
            # Silence before the bell is not the source's fault; measure from the reopening.
            self._session_start_ms = now_ms
            self._left_session = False
        down = {name: self._is_down(name, now_ms) for name in self._health}
        for name, is_down in down.items():
            if is_down:
                self._health[name].up_since_ms = None
        if down[self.active]:
            return self._handle_active_down(now_ms, down)
        self._stranded_logged = False
        return self._maybe_recover(now_ms, down)

    def _handle_active_down(self, now_ms: int, down: dict[str, bool]) -> SwitchDecision | None:
        other = self._other(self.active)
        if other is not None and not down[other]:
            reason: SwitchReason = (
                "disconnect" if self._health[self.active].disconnected else "silence"
            )
            return self._switch_to(other, reason, now_ms)
        if not self._stranded_logged:
            self._stranded_logged = True
            logger.error(
                "active source %s is down and there is no healthy standby; "
                "staying on it until it recovers",
                self.active,
            )
        return None

    def _maybe_recover(self, now_ms: int, down: dict[str, bool]) -> SwitchDecision | None:
        if self.active == self._primary or down[self._primary]:
            return None
        up_since = self._health[self._primary].up_since_ms
        if up_since is None or now_ms - up_since < self._recover_ms:
            return None
        return self._switch_to(self._primary, "recovered", now_ms)

    def _switch_to(self, target: str, reason: SwitchReason, now_ms: int) -> SwitchDecision:
        decision = SwitchDecision(self.active, target, reason)
        logger.warning(
            "source switch %s -> %s (%s) at %d", decision.from_source, target, reason, now_ms
        )
        self.active = target
        self._stranded_logged = False
        return decision

    def _is_down(self, source: str, now_ms: int) -> bool:
        health = self._health[source]
        if health.disconnected:
            return True
        assert self._first_tick_ms is not None  # set at the top of tick()
        baseline = (
            health.last_message_ms if health.last_message_ms is not None else self._first_tick_ms
        )
        if self._session_start_ms is not None:
            baseline = max(baseline, self._session_start_ms)
        return now_ms - baseline >= self._silence_ms

    def _other(self, source: str) -> str | None:
        if source == self._primary:
            return self._standby
        return self._primary
