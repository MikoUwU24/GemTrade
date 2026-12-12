"""Indicator contracts shared with the TypeScript plane.

`_generated.py` and `indicator_catalog.json` are produced by `pnpm contracts:gen` from
`packages/contracts`; never edit them by hand. CI fails when they drift.
"""

import json
from collections.abc import Mapping
from importlib.resources import files

from pydantic import BaseModel, ConfigDict, TypeAdapter

from gemtrade_data.contracts._generated import ForeignFlow, IndicatorParams, MacdParams

CATALOG_RESOURCE = "indicator_catalog.json"
CHANNELS_RESOURCE = "channels.json"


class ParameterSpec(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    min: float
    max: float
    default: float
    integer: bool


class IndicatorSpec(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    id: str
    label: str
    params: tuple[ParameterSpec, ...]
    outputs: tuple[str, ...]
    defaults: tuple[IndicatorParams, ...]


_CATALOG_ADAPTER = TypeAdapter(list[IndicatorSpec])


def load_indicator_catalog() -> list[IndicatorSpec]:
    raw = files(__package__).joinpath(CATALOG_RESOURCE).read_text(encoding="utf-8")
    return _CATALOG_ADAPTER.validate_json(raw)


def parse_indicator_params(raw: Mapping[str, object]) -> IndicatorParams:
    """Validate params like the TS schema does.

    JSON Schema cannot express the Zod refinement `fast < slow`, so the generated
    model accepts it; this is the one place Python callers get the full rule.
    """
    params = IndicatorParams.model_validate(raw)
    match params.root:
        case MacdParams(fast=fast, slow=slow) if fast >= slow:
            raise ValueError(f"MACD fast period ({fast}) must be shorter than slow period ({slow})")
    return params


INDICATOR_OUTPUTS: dict[str, tuple[str, ...]] = {
    spec.id: spec.outputs for spec in load_indicator_catalog()
}

_CHANNELS: dict[str, str] = json.loads(
    files(__package__).joinpath(CHANNELS_RESOURCE).read_text(encoding="utf-8")
)
ALERTS_CHANGED_CHANNEL = _CHANNELS["alertsChanged"]

__all__ = [
    "ALERTS_CHANGED_CHANNEL",
    "INDICATOR_OUTPUTS",
    "ForeignFlow",
    "IndicatorParams",
    "IndicatorSpec",
    "ParameterSpec",
    "load_indicator_catalog",
    "parse_indicator_params",
]
