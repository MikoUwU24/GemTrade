import os
from datetime import datetime
from typing import Protocol

import psycopg
from dagster import ConfigurableResource

from gemtrade_data.adapters.base import HistoricalSource
from gemtrade_data.adapters.dnse_catalog import DerivativesCatalogSource, build_dnse_catalog
from gemtrade_data.adapters.registry import build_source
from gemtrade_data.config import Settings
from gemtrade_data.db.connection import connect
from gemtrade_data.jobs.ingest_daily import VN_TIMEZONE
from gemtrade_data.jobs.seed_reference import SecurityDefinitions, build_secdefs


class EodServices(Protocol):
    """What the EOD assets and checks need; tests inject a fake with the same shape."""

    def connect(self) -> psycopg.Connection: ...

    def settings(self) -> Settings: ...

    def source(self) -> HistoricalSource: ...

    def catalog(self) -> DerivativesCatalogSource: ...

    def now(self) -> datetime: ...

    def secdefs(self) -> SecurityDefinitions: ...


class GemtradeResource(ConfigurableResource["GemtradeResource"]):
    """Production wiring: settings from the process env, `database_url` from Dagster config."""

    database_url: str

    def settings(self) -> Settings:
        return Settings.from_env({**os.environ, "DATABASE_URL": self.database_url})

    def connect(self) -> psycopg.Connection:
        return connect(self.settings())

    def source(self) -> HistoricalSource:
        return build_source(self.settings())

    def catalog(self) -> DerivativesCatalogSource:
        return build_dnse_catalog(self.settings())

    def now(self) -> datetime:
        return datetime.now(VN_TIMEZONE)

    def secdefs(self) -> SecurityDefinitions:
        return build_secdefs(self.settings())
