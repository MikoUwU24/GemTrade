"""Latest cumulative foreign snapshot per symbol, shared by the stream and REST poller."""

from collections.abc import Sequence

import redis

from gemtrade_data.contracts import ForeignFlow

FOREIGN_TTL_S = 345_600
_WRITE_NEWER = """
local current = redis.call('HGET', KEYS[1], 'ts')
if current and tonumber(current) >= tonumber(ARGV[1]) then return 0 end
redis.call('HSET', KEYS[1], 'ts', ARGV[1], 'json', ARGV[2])
redis.call('EXPIRE', KEYS[1], ARGV[3])
return 1
"""


def _key(symbol: str) -> str:
    return f"foreign:{symbol}"


class ForeignStore:
    def __init__(self, valkey: redis.Redis) -> None:
        self._valkey = valkey
        self._write_newer = valkey.register_script(_WRITE_NEWER)

    def write(self, flow: ForeignFlow) -> bool:
        return bool(
            self._write_newer(
                keys=[_key(flow.symbol)], args=[flow.ts, flow.model_dump_json(), FOREIGN_TTL_S]
            )
        )

    def read_many(self, symbols: Sequence[str]) -> dict[str, ForeignFlow]:
        with self._valkey.pipeline(transaction=False) as pipe:
            for symbol in symbols:
                pipe.hget(_key(symbol), "json")
            return {
                symbol: ForeignFlow.model_validate_json(payload)
                for symbol, payload in zip(symbols, pipe.execute(), strict=True)
                if payload is not None
            }
