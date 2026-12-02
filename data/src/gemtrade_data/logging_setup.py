"""Stdlib logging configuration for long-running gemtrade-data CLI services."""

from __future__ import annotations

import logging
import os

LOG_FORMAT = "%(asctime)s %(levelname)s %(name)s %(message)s"


def configure_logging(level: str | None = None) -> None:
    """Configure root logging for long-running CLI entrypoints.

    Resolves the level from ``level`` if provided, otherwise from ``LOG_LEVEL``
    in the environment, defaulting to ``"INFO"``. Uses ``force=True`` so any
    handler attached earlier by a library cannot suppress INFO logs.
    """
    raw = level if level is not None else os.environ.get("LOG_LEVEL", "INFO")
    resolved = raw.strip().upper() or "INFO"
    numeric = getattr(logging, resolved, None)
    if not isinstance(numeric, int):
        numeric = logging.INFO
    logging.basicConfig(level=numeric, format=LOG_FORMAT, force=True)
