import logging
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class AliasChange:
    added: list[str]
    removed: list[str]


class AliasResolver:
    """Resolves continuous futures aliases (e.g. VN30F1M) and detects daily rolls.

    `resolve()` establishes the requested symbol list at startup; subsequent `refresh()` calls
    re-query the loader for the given trading date and return the symbol diff
    (`added` / `removed`). Explicitly requested real contracts are never removed when an alias
    rolls off them.
    """

    def __init__(self, load: Callable[[date], Mapping[str, str]]) -> None:
        self._load = load
        self._requested: tuple[str, ...] = ()
        self._aliases: dict[str, str] = {}
        self._resolved: list[str] = []

    @property
    def aliases(self) -> Mapping[str, str]:
        return dict(self._aliases)

    def resolve(self, requested: Sequence[str], trading_date: date) -> list[str]:
        self._requested = tuple(requested)
        self._aliases = dict(self._load(trading_date))
        self._resolved = _apply_aliases(self._requested, self._aliases)
        return list(self._resolved)

    def refresh(self, trading_date: date) -> AliasChange | None:
        try:
            new_aliases = dict(self._load(trading_date))
        except Exception as exc:
            logger.warning("alias refresh failed (%r); keeping current subscriptions", exc)
            return None
        new_resolved = _apply_aliases(self._requested, new_aliases)
        old_set = set(self._resolved)
        new_set = set(new_resolved)
        added = [symbol for symbol in new_resolved if symbol not in old_set]
        removed = [symbol for symbol in self._resolved if symbol not in new_set]
        for symbol in dict.fromkeys(self._requested):
            old_target = self._aliases.get(symbol, symbol)
            new_target = new_aliases.get(symbol, symbol)
            if old_target != new_target:
                logger.info("alias roll %s: %s -> %s", symbol, old_target, new_target)
        self._aliases = new_aliases
        self._resolved = new_resolved
        if not added and not removed:
            return None
        return AliasChange(added=added, removed=removed)


def _apply_aliases(requested: Sequence[str], aliases: Mapping[str, str]) -> list[str]:
    return list(dict.fromkeys(aliases.get(symbol, symbol) for symbol in requested))
