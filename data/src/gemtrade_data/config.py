import os
from collections.abc import Mapping
from dataclasses import dataclass

DEFAULT_BRONZE_URI = "file://./.bronze"
DEFAULT_SOURCE_DELAY_SEC = 1.0
DEFAULT_SSI_BASE_URL = "https://fc-data.ssi.com.vn"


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

    @classmethod
    def from_env(cls, env: Mapping[str, str] = os.environ) -> "Settings":
        database_url = env.get("DATABASE_URL")
        if not database_url:
            raise ValueError("DATABASE_URL is not set; export it (see .env.example) and retry")
        return cls(
            database_url=database_url,
            bronze_uri=_optional(env, "BRONZE_URI") or DEFAULT_BRONZE_URI,
            s3_endpoint_url=_optional(env, "S3_ENDPOINT_URL"),
            s3_access_key_id=_optional(env, "S3_ACCESS_KEY_ID"),
            s3_secret_access_key=_optional(env, "S3_SECRET_ACCESS_KEY"),
            source_delay_sec=_parse_delay(env.get("SOURCE_DELAY_SEC")),
            ssi_base_url=_optional(env, "SSI_BASE_URL") or DEFAULT_SSI_BASE_URL,
            ssi_consumer_id=_optional(env, "SSI_CONSUMER_ID"),
            ssi_consumer_secret=_optional(env, "SSI_CONSUMER_SECRET"),
        )

    def storage_options(self) -> dict[str, object] | None:
        if self.bronze_uri.startswith("file://"):
            return None
        options: dict[str, object] = {
            "key": self.s3_access_key_id,
            "secret": self.s3_secret_access_key,
        }
        if self.s3_endpoint_url:
            options["client_kwargs"] = {"endpoint_url": self.s3_endpoint_url}
        return options
