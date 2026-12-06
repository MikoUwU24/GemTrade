from gemtrade_data.screener.dbt_runner import DBT_PROJECT_DIR, dbt_env_from_url, run_dbt


def test_dbt_env_from_url_splits_components() -> None:
    env = dbt_env_from_url("postgres://u:p%40ss@db:5433/gemtrade_test?sslmode=disable")
    assert env == {
        "DBT_PG_HOST": "db",
        "DBT_PG_PORT": "5433",
        "DBT_PG_USER": "u",
        "DBT_PG_PASSWORD": "p@ss",
        "DBT_PG_DBNAME": "gemtrade_test",
        "DBT_PG_SSLMODE": "disable",
    }


def test_dbt_env_from_url_defaults() -> None:
    env = dbt_env_from_url("postgresql://alice:secret@localhost/gemtrade")
    assert env == {
        "DBT_PG_HOST": "localhost",
        "DBT_PG_PORT": "5432",
        "DBT_PG_USER": "alice",
        "DBT_PG_PASSWORD": "secret",
        "DBT_PG_DBNAME": "gemtrade",
        "DBT_PG_SSLMODE": "prefer",
    }


def test_dbt_parse_succeeds() -> None:
    assert DBT_PROJECT_DIR.is_dir()
    result = run_dbt(
        ["parse"],
        "postgres://gemtrade:gemtrade@localhost:5433/gemtrade_test?sslmode=disable",
    )
    assert result.success is True
    assert result.failed_nodes == ()
