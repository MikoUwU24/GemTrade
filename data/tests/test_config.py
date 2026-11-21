import pytest

from gemtrade_data.config import Settings


def test_from_env_defaults() -> None:
    s = Settings.from_env({"DATABASE_URL": "postgres://x"})
    assert s.bronze_uri == "file://./.bronze"
    assert s.source_delay_sec == 1.0
    assert s.ssi_base_url == "https://fc-data.ssi.com.vn"
    assert s.ssi_consumer_id is None
    assert s.ssi_consumer_secret is None
    assert s.storage_options() is None


def test_from_env_requires_database_url() -> None:
    with pytest.raises(ValueError, match="DATABASE_URL"):
        Settings.from_env({})


def test_empty_string_env_becomes_none() -> None:
    s = Settings.from_env({"DATABASE_URL": "postgres://x", "S3_ACCESS_KEY_ID": ""})
    assert s.s3_access_key_id is None


def test_ssi_keys_read_from_env() -> None:
    s = Settings.from_env(
        {"DATABASE_URL": "postgres://x", "SSI_CONSUMER_ID": "id", "SSI_CONSUMER_SECRET": "sec"}
    )
    assert (s.ssi_consumer_id, s.ssi_consumer_secret) == ("id", "sec")


def test_malformed_source_delay_names_variable() -> None:
    with pytest.raises(ValueError, match="SOURCE_DELAY_SEC"):
        Settings.from_env({"DATABASE_URL": "postgres://x", "SOURCE_DELAY_SEC": "abc"})


def test_storage_options_for_s3() -> None:
    s = Settings.from_env(
        {
            "DATABASE_URL": "postgres://x",
            "BRONZE_URI": "s3://b",
            "S3_ENDPOINT_URL": "https://r2",
            "S3_ACCESS_KEY_ID": "k",
            "S3_SECRET_ACCESS_KEY": "s",
        }
    )
    assert s.storage_options() == {
        "key": "k",
        "secret": "s",
        "client_kwargs": {"endpoint_url": "https://r2"},
    }


def test_empty_bronze_uri_falls_back_to_default() -> None:
    s = Settings.from_env({"DATABASE_URL": "postgres://x", "BRONZE_URI": ""})
    assert s.bronze_uri == "file://./.bronze"
