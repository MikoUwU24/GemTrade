import os
from collections.abc import Sequence
from datetime import datetime
from typing import Protocol

import psycopg
import redis
from dagster import ConfigurableResource

from gemtrade_data.adapters.base import HistoricalSource
from gemtrade_data.adapters.corporate_events import CorporateEventSource
from gemtrade_data.adapters.dnse_catalog import DerivativesCatalogSource, build_dnse_catalog
from gemtrade_data.adapters.dnse_events import DnseEvents
from gemtrade_data.adapters.dnse_source import build_dnse_client
from gemtrade_data.adapters.registry import build_source
from gemtrade_data.config import Settings
from gemtrade_data.db.connection import connect
from gemtrade_data.jobs.alerts_daily import (
    build_alert_change_publisher,
    build_user_notifier,
)
from gemtrade_data.jobs.foreign_flows import ForeignFetch, build_foreign_fetch
from gemtrade_data.jobs.ingest_daily import VN_TIMEZONE
from gemtrade_data.jobs.seed_reference import SecurityDefinitions, build_secdefs
from gemtrade_data.orchestration.trading_jobs import (
    HttpTradingJobs,
    TradingJobs,
    TradingJobsError,
)


class EodServices(Protocol):
    """What the EOD assets and checks need; tests inject a fake with the same shape."""

    def connect(self) -> psycopg.Connection: ...

    def settings(self) -> Settings: ...

    def source(self) -> HistoricalSource: ...

    def catalog(self) -> DerivativesCatalogSource: ...

    def now(self) -> datetime: ...

    def foreign_fetch(self) -> ForeignFetch: ...

    def secdefs(self) -> SecurityDefinitions: ...

    def trading_jobs(self) -> TradingJobs: ...

    def corporate_sources(self) -> Sequence[CorporateEventSource]: ...

    def publish_notification(self, user_id: str, notif_id: str, notif_type: str) -> None: ...

    def publish_alert_changed(self, alert_id: str, op: str) -> None: ...


class GemtradeResource(ConfigurableResource["GemtradeResource"]):
    """Production wiring: settings from the process env, `database_url` from Dagster config."""

    database_url: str
    trading_jobs_url: str = "http://127.0.0.1:8091"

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

    def foreign_fetch(self) -> ForeignFetch:
        return build_foreign_fetch(self.settings())

    def secdefs(self) -> SecurityDefinitions:
        return build_secdefs(self.settings())

    def trading_jobs(self) -> TradingJobs:
        token = os.environ.get("INTERNAL_JOBS_TOKEN", "")
        if not token:
            raise TradingJobsError("INTERNAL_JOBS_TOKEN is not set in the environment")
        return HttpTradingJobs(base_url=self.trading_jobs_url, token=token)

    def corporate_sources(self) -> Sequence[CorporateEventSource]:
        return [DnseEvents(build_dnse_client(self.settings()))]

    def publish_notification(self, user_id: str, notif_id: str, notif_type: str) -> None:
        url = os.environ.get("VALKEY_URL", "redis://localhost:6380/0")
        client = redis.Redis.from_url(url, decode_responses=True)
        try:
            build_user_notifier(client)(user_id, notif_id, notif_type)
        finally:
            client.close()

    def publish_alert_changed(self, alert_id: str, op: str) -> None:
        url = os.environ.get("VALKEY_URL", "redis://localhost:6380/0")
        client = redis.Redis.from_url(url, decode_responses=True)
        try:
            build_alert_change_publisher(client)(alert_id, op)
        finally:
            client.close()
