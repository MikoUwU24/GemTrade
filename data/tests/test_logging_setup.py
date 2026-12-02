from __future__ import annotations

import logging
from collections.abc import Iterator
from unittest.mock import patch

import pytest

from gemtrade_data import cli
from gemtrade_data.logging_setup import configure_logging


@pytest.fixture(autouse=True)
def _restore_root_logger() -> Iterator[None]:
    root = logging.getLogger()
    prev_level = root.level
    prev_handlers = list(root.handlers)
    try:
        yield
    finally:
        root.handlers.clear()
        for handler in prev_handlers:
            root.addHandler(handler)
        root.setLevel(prev_level)


def test_configure_logging_honours_log_level(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv("LOG_LEVEL", raising=False)
    configure_logging()
    logger = logging.getLogger("gemtrade_data.test_default")
    logger.info("default info visible")
    err = capsys.readouterr().err
    assert "INFO gemtrade_data.test_default default info visible" in err

    monkeypatch.setenv("LOG_LEVEL", "WARNING")
    configure_logging()
    logger.info("info suppressed at warning")
    logger.warning("warning visible")
    err = capsys.readouterr().err
    assert "info suppressed at warning" not in err
    assert "WARNING gemtrade_data.test_default warning visible" in err


def test_configure_logging_overrides_existing_root_handler(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv("LOG_LEVEL", raising=False)
    root = logging.getLogger()
    root.setLevel(logging.ERROR)
    root.addHandler(logging.NullHandler())

    configure_logging()
    logging.getLogger("gemtrade_data.test_force").info("forced info")
    err = capsys.readouterr().err
    assert "INFO gemtrade_data.test_force forced info" in err


def test_long_running_cli_entrypoints_configure_logging() -> None:
    with (
        patch.object(cli, "configure_logging") as mock_cfg,
        patch.object(cli, "_ingest_specs", side_effect=RuntimeError("stop")),
    ):
        assert cli.main(["ingest", "--primary", "dnse", "--symbols", "FPT"]) == cli.EXIT_FAILED
        mock_cfg.assert_called_once_with()

    with (
        patch.object(cli, "configure_logging") as mock_cfg,
        patch.object(cli.Settings, "from_env", side_effect=RuntimeError("stop")),
    ):
        assert cli.main(["process"]) == cli.EXIT_FAILED
        mock_cfg.assert_called_once_with()

    with (
        patch.object(cli, "configure_logging") as mock_cfg,
        patch.object(cli, "TickArchiver", side_effect=RuntimeError("stop")),
    ):
        assert cli.main(["archive"]) == cli.EXIT_FAILED
        mock_cfg.assert_called_once_with()

    with (
        patch.object(cli, "configure_logging") as mock_cfg,
        patch.object(cli.redis.Redis, "from_url", side_effect=RuntimeError("stop")),
    ):
        assert cli.main(["md", "live", "--symbols", "BTCUSDT"]) == cli.EXIT_FAILED
        mock_cfg.assert_called_once_with()
