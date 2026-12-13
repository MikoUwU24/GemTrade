import psycopg

from gemtrade_data.config import Settings


def connect(settings: Settings, *, autocommit: bool = False) -> psycopg.Connection:
    """Open a Postgres connection (default autocommit=False; daemons pass autocommit=True)."""
    return psycopg.connect(settings.database_url, autocommit=autocommit)
