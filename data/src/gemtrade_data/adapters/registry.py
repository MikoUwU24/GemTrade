from collections.abc import Callable, Mapping

from gemtrade_data.adapters.base import HistoricalSource
from gemtrade_data.adapters.dnse_source import build_dnse_source
from gemtrade_data.adapters.ssi_source import build_ssi_source
from gemtrade_data.config import HistoricalSourceName, Settings

SOURCE_BUILDERS: Mapping[HistoricalSourceName, Callable[[Settings], HistoricalSource]] = {
    "dnse": build_dnse_source,
    "ssi": build_ssi_source,
}


def build_source(settings: Settings) -> HistoricalSource:
    return SOURCE_BUILDERS[settings.historical_source](settings)
