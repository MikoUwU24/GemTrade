import pytest

from gemtrade_data import cli
from gemtrade_data.adapters.registry import build_source
from gemtrade_data.config import Settings

BASE_ENV = {"DATABASE_URL": "postgresql://x/y"}
DNSE_ENV = {**BASE_ENV, "DNSE_API_KEY": "key", "DNSE_API_SECRET": "secret"}
SSI_ENV = {
    **BASE_ENV,
    "HISTORICAL_SOURCE": "ssi",
    "SSI_CONSUMER_ID": "id",
    "SSI_CONSUMER_SECRET": "secret",
}


def test_default_builds_dnse() -> None:
    assert build_source(Settings.from_env(DNSE_ENV)).name == "dnse_lightspeed"


def test_ssi_selected_by_env() -> None:
    assert build_source(Settings.from_env(SSI_ENV)).name == "ssi_fcdata"


def test_missing_dnse_keys_message() -> None:
    with pytest.raises(ValueError, match="DNSE_API_KEY"):
        build_source(Settings.from_env(BASE_ENV))


def test_cli_source_flag_parsed() -> None:
    assert cli._parse_args(["--source", "ssi", "seed-instruments"]).source == "ssi"
    assert cli._parse_args(["seed-instruments"]).source is None


def test_cli_source_flag_overrides_env() -> None:
    settings = Settings.from_env(DNSE_ENV)
    assert cli._apply_source_override(settings, "ssi").historical_source == "ssi"
    assert cli._apply_source_override(settings, None) is settings
