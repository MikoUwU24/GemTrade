import pytest

from gemtrade_data.config import Settings


def test_from_env_defaults() -> None:
    s = Settings.from_env({"DATABASE_URL": "postgres://x"})
    assert s.bronze_uri == "file://./.bronze"
    assert s.gold_uri == "file://./.gold"
    assert s.source_delay_sec == 1.0
    assert s.ssi_base_url == "https://fc-data.ssi.com.vn"
    assert s.ssi_consumer_id is None
    assert s.ssi_consumer_secret is None
    assert s.storage_options() is None
    assert s.storage_options(s.gold_uri) is None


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


def test_gold_uri_override_and_empty_fallback() -> None:
    s = Settings.from_env({"DATABASE_URL": "postgres://x", "GOLD_URI": ""})
    assert s.gold_uri == "file://./.gold"

    s_s3 = Settings.from_env(
        {
            "DATABASE_URL": "postgres://x",
            "GOLD_URI": "s3://gemtrade-gold",
            "S3_ENDPOINT_URL": "https://r2",
            "S3_ACCESS_KEY_ID": "k",
            "S3_SECRET_ACCESS_KEY": "s",
        }
    )
    assert s_s3.gold_uri == "s3://gemtrade-gold"
    assert s_s3.storage_options() is None
    assert s_s3.storage_options(s_s3.gold_uri) == {
        "key": "k",
        "secret": "s",
        "client_kwargs": {"endpoint_url": "https://r2"},
    }


def test_dnse_defaults() -> None:
    s = Settings.from_env({"DATABASE_URL": "postgres://x"})
    assert s.historical_source == "dnse"
    assert s.dnse_base_url == "https://openapi.dnse.com.vn"
    assert s.dnse_date_header == "Date"
    assert s.dnse_api_version == "2026-07-23"
    assert s.dnse_api_key is None
    assert s.dnse_api_secret is None


def test_dnse_keys_and_overrides_read_from_env() -> None:
    s = Settings.from_env(
        {
            "DATABASE_URL": "postgres://x",
            "DNSE_API_KEY": "k",
            "DNSE_API_SECRET": "s",
            "DNSE_BASE_URL": "https://dnse.test",
            "DNSE_DATE_HEADER": "X-Aux-Date",
            "DNSE_API_VERSION": "2030-01-01",
        }
    )
    assert (s.dnse_api_key, s.dnse_api_secret) == ("k", "s")
    assert s.dnse_base_url == "https://dnse.test"
    assert s.dnse_date_header == "X-Aux-Date"
    assert s.dnse_api_version == "2030-01-01"


def test_historical_source_ssi_accepted() -> None:
    s = Settings.from_env({"DATABASE_URL": "postgres://x", "HISTORICAL_SOURCE": "ssi"})
    assert s.historical_source == "ssi"


def test_unknown_historical_source_names_variable() -> None:
    with pytest.raises(ValueError, match="HISTORICAL_SOURCE"):
        Settings.from_env({"DATABASE_URL": "postgres://x", "HISTORICAL_SOURCE": "vnstock"})
