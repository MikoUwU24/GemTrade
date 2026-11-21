import pytest

from gemtrade_data.config import Settings


def test_from_env_defaults():
    s = Settings.from_env({"DATABASE_URL": "postgres://x"})
    assert s.bronze_uri == "file://./.bronze"
    assert s.vnstock_delay_sec == 3.5
    assert s.storage_options() is None


def test_from_env_requires_database_url():
    with pytest.raises(ValueError, match="DATABASE_URL"):
        Settings.from_env({})


def test_storage_options_for_s3():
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
