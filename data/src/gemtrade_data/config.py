import os
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal, cast

DEFAULT_BRONZE_URI = "file://./.bronze"
DEFAULT_GOLD_URI = "file://./.gold"
DEFAULT_SOURCE_DELAY_SEC = 1.0
DEFAULT_SSI_BASE_URL = "https://fc-data.ssi.com.vn"
DEFAULT_DNSE_BASE_URL = "https://openapi.dnse.com.vn"
DEFAULT_DNSE_DATE_HEADER = "Date"
DEFAULT_DNSE_API_VERSION = "2026-07-23"
DEFAULT_DNSE_STREAM_URL = "wss://ws-openapi.dnse.com.vn/v1/stream?encoding=msgpack"
HISTORICAL_SOURCE_NAMES = ("dnse", "ssi")

HistoricalSourceName = Literal["dnse", "ssi"]


def _optional(env: Mapping[str, str], name: str) -> str | None:
    return env.get(name) or None


def _parse_delay(raw: str | None) -> float:
    if not raw:
        return DEFAULT_SOURCE_DELAY_SEC
    try:
        return float(raw)
    except ValueError as exc:
        raise ValueError(
            f"SOURCE_DELAY_SEC={raw!r} is not a number; set it to seconds such as 1.0"
        ) from exc


def _parse_historical_source(raw: str | None) -> HistoricalSourceName:
    if not raw:
        return "dnse"
    if raw not in HISTORICAL_SOURCE_NAMES:
        raise ValueError(
            f"HISTORICAL_SOURCE={raw!r} is not supported; set it to one of "
            f"{', '.join(HISTORICAL_SOURCE_NAMES)}"
        )
    return cast(HistoricalSourceName, raw)


@dataclass(frozen=True, slots=True)
class Settings:
    database_url: str
    bronze_uri: str
    s3_endpoint_url: str | None
    s3_access_key_id: str | None
    s3_secret_access_key: str | None
    source_delay_sec: float
    ssi_base_url: str
    ssi_consumer_id: str | None
    ssi_consumer_secret: str | None
    historical_source: HistoricalSourceName
    dnse_base_url: str
    dnse_api_key: str | None
    dnse_api_secret: str | None
    dnse_date_header: str
    dnse_api_version: str
    dnse_stream_url: str = DEFAULT_DNSE_STREAM_URL
    gold_uri: str = DEFAULT_GOLD_URI

    @classmethod
    def from_env(cls, env: Mapping[str, str] = os.environ) -> "Settings":
        database_url = env.get("DATABASE_URL")
        if not database_url:
            raise ValueError("DATABASE_URL is not set; export it (see .env.example) and retry")
        return cls(
            database_url=database_url,
            bronze_uri=_optional(env, "BRONZE_URI") or DEFAULT_BRONZE_URI,
            gold_uri=_optional(env, "GOLD_URI") or DEFAULT_GOLD_URI,
            s3_endpoint_url=_optional(env, "S3_ENDPOINT_URL"),
            s3_access_key_id=_optional(env, "S3_ACCESS_KEY_ID"),
            s3_secret_access_key=_optional(env, "S3_SECRET_ACCESS_KEY"),
            source_delay_sec=_parse_delay(env.get("SOURCE_DELAY_SEC")),
            ssi_base_url=_optional(env, "SSI_BASE_URL") or DEFAULT_SSI_BASE_URL,
            ssi_consumer_id=_optional(env, "SSI_CONSUMER_ID"),
            ssi_consumer_secret=_optional(env, "SSI_CONSUMER_SECRET"),
            historical_source=_parse_historical_source(env.get("HISTORICAL_SOURCE")),
            dnse_base_url=_optional(env, "DNSE_BASE_URL") or DEFAULT_DNSE_BASE_URL,
            dnse_api_key=_optional(env, "DNSE_API_KEY"),
            dnse_api_secret=_optional(env, "DNSE_API_SECRET"),
            dnse_date_header=_optional(env, "DNSE_DATE_HEADER") or DEFAULT_DNSE_DATE_HEADER,
            dnse_api_version=_optional(env, "DNSE_API_VERSION") or DEFAULT_DNSE_API_VERSION,
            dnse_stream_url=_optional(env, "DNSE_STREAM_URL") or DEFAULT_DNSE_STREAM_URL,
        )

    def storage_options(self, uri: str | None = None) -> dict[str, object] | None:
        target = self.bronze_uri if uri is None else uri
        if target.startswith("file://") or "://" not in target:
            return None
        options: dict[str, object] = {
            "key": self.s3_access_key_id,
            "secret": self.s3_secret_access_key,
        }
        if self.s3_endpoint_url:
            options["client_kwargs"] = {"endpoint_url": self.s3_endpoint_url}
        return options
