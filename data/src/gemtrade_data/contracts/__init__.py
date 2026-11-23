"""Indicator contracts shared with the TypeScript plane.

`_generated.py` and `indicator_catalog.json` are produced by `pnpm contracts:gen` from
`packages/contracts`; never edit them by hand. CI fails when they drift.
"""

from importlib.resources import files

from pydantic import BaseModel, ConfigDict, TypeAdapter

from gemtrade_data.contracts._generated import IndicatorParams

CATALOG_RESOURCE = "indicator_catalog.json"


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


INDICATOR_OUTPUTS: dict[str, tuple[str, ...]] = {
    spec.id: spec.outputs for spec in load_indicator_catalog()
}

__all__ = [
    "INDICATOR_OUTPUTS",
    "IndicatorParams",
    "IndicatorSpec",
    "ParameterSpec",
    "load_indicator_catalog",
]
