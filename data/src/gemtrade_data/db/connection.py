import psycopg

from gemtrade_data.config import Settings


def connect(settings: Settings) -> psycopg.Connection:
    """Open a connection with autocommit off; the caller owns commit/rollback."""
    return psycopg.connect(settings.database_url, autocommit=False)
