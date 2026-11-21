import os
from collections.abc import Mapping
from dataclasses import dataclass

DEFAULT_BRONZE_URI = "file://./.bronze"
DEFAULT_VNSTOCK_DELAY_SEC = 3.5


@dataclass(frozen=True, slots=True)
class Settings:
    database_url: str
    bronze_uri: str
    s3_endpoint_url: str | None
    s3_access_key_id: str | None
    s3_secret_access_key: str | None
    vnstock_delay_sec: float

    @classmethod
    def from_env(cls, env: Mapping[str, str] = os.environ) -> "Settings":
        database_url = env.get("DATABASE_URL")
        if not database_url:
            raise ValueError("DATABASE_URL is not set; export it (see .env.example) and retry")
        return cls(
            database_url=database_url,
            bronze_uri=env.get("BRONZE_URI", DEFAULT_BRONZE_URI),
            s3_endpoint_url=env.get("S3_ENDPOINT_URL"),
            s3_access_key_id=env.get("S3_ACCESS_KEY_ID"),
            s3_secret_access_key=env.get("S3_SECRET_ACCESS_KEY"),
            vnstock_delay_sec=float(env.get("VNSTOCK_DELAY_SEC", DEFAULT_VNSTOCK_DELAY_SEC)),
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
