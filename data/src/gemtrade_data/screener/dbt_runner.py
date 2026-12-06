import os
import threading
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit

from dbt.cli.main import dbtRunner

DBT_PROJECT_DIR: Path = Path(__file__).resolve().parents[3] / "dbt"

_DEFAULT_PORT = "5432"
_DEFAULT_SSLMODE = "prefer"
_FAILED_STATUSES = frozenset({"error", "fail"})
_ENV_LOCK = threading.Lock()


@dataclass(frozen=True, slots=True)
class DbtRunResult:
    success: bool
    failed_nodes: tuple[str, ...] = ()


def dbt_env_from_url(database_url: str) -> dict[str, str]:
    """Parse a Postgres URL into DBT_PG_* env vars for profiles.yml."""
    parts = urlsplit(database_url)
    host = parts.hostname or ""
    port = str(parts.port) if parts.port is not None else _DEFAULT_PORT
    user = unquote(parts.username) if parts.username is not None else ""
    password = unquote(parts.password) if parts.password is not None else ""
    dbname = unquote(parts.path.lstrip("/"))
    query = parse_qs(parts.query)
    sslmode = query.get("sslmode", [_DEFAULT_SSLMODE])[0] or _DEFAULT_SSLMODE
    return {
        "DBT_PG_HOST": host,
        "DBT_PG_PORT": port,
        "DBT_PG_USER": user,
        "DBT_PG_PASSWORD": password,
        "DBT_PG_DBNAME": dbname,
        "DBT_PG_SSLMODE": sslmode,
    }


@contextmanager
def _scoped_env(updates: Mapping[str, str]) -> Iterator[None]:
    with _ENV_LOCK:
        previous: dict[str, str | None] = {k: os.environ.get(k) for k in updates}
        os.environ.update(updates)
        try:
            yield
        finally:
            for key, old_value in previous.items():
                if old_value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = old_value


def _extract_failed_nodes(result_obj: Any) -> tuple[str, ...]:
    if result_obj is None:
        return ()
    results = getattr(result_obj, "results", None)
    if results is None:
        return ()
    failed: list[str] = []
    for item in results:
        status = str(getattr(item, "status", "")).lower()
        if status in _FAILED_STATUSES:
            node = getattr(item, "node", None)
            unique_id = getattr(node, "unique_id", None)
            if isinstance(unique_id, str):
                failed.append(unique_id)
    return tuple(failed)


def run_dbt(args: Sequence[str], database_url: str) -> DbtRunResult:
    """Invoke dbt-core in-process with connection credentials scoped to DBT_PG_* env vars."""
    env = dbt_env_from_url(database_url)
    cli_args = [
        "--log-path",
        str(DBT_PROJECT_DIR / "logs"),
        *args,
        "--project-dir",
        str(DBT_PROJECT_DIR),
        "--profiles-dir",
        str(DBT_PROJECT_DIR),
        "--target-path",
        str(DBT_PROJECT_DIR / "target"),
    ]
    with _scoped_env(env):
        res = dbtRunner().invoke(cli_args)
    failed_nodes = _extract_failed_nodes(res.result)
    return DbtRunResult(success=bool(res.success), failed_nodes=failed_nodes)
