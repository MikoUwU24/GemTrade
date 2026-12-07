"""DB tests for Task E4 backtest worker (SKIP LOCKED, timeout, retention, notifications)."""

from __future__ import annotations

import datetime
import json
import os
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import psycopg
import pyarrow as pa
import pyarrow.parquet as pq
import pytest
from conftest import DEFAULT_TEST_DATABASE_URL

from gemtrade_data.backtest.engine import CostProvider
from gemtrade_data.backtest.worker import Run, claim_next_run, process_run
from gemtrade_data.config import Settings
from gemtrade_data.contracts._generated import BacktestResult
from gemtrade_data.jobs.gold_parquet import INSTRUMENTS_SCHEMA, OHLCV_1D_SCHEMA


def _db_url() -> str:
    return os.environ.get("TEST_DATABASE_URL", DEFAULT_TEST_DATABASE_URL)


def _settings(gold_dir: Path) -> Settings:
    return Settings.from_env(
        {
            "DATABASE_URL": _db_url(),
            "GOLD_URI": f"file://{gold_dir}",
        }
    )


def _seed_parquet(gold_dir: Path) -> None:
    part_dir = gold_dir / "ohlcv_1d" / "year=2030"
    part_dir.mkdir(parents=True, exist_ok=True)
    dates = [
        datetime.date(2030, 1, 2),
        datetime.date(2030, 1, 3),
        datetime.date(2030, 1, 4),
        datetime.date(2030, 1, 7),
        datetime.date(2030, 1, 8),
    ]
    pq.write_table(
        pa.table(
            {
                "symbol": ["BTWK1"] * len(dates) + ["VNINDEX"] * len(dates),
                "date": dates + dates,
                "open": [10_000, 10_000, 10_200, 10_500, 10_600] + [120000] * len(dates),
                "high": [10_200, 10_300, 10_500, 10_700, 10_800] + [121000] * len(dates),
                "low": [9_900, 9_900, 10_100, 10_400, 10_500] + [119000] * len(dates),
                "close": [
                    10_100,
                    10_200,
                    10_500,
                    10_600,
                    10_700,
                    120000,
                    120500,
                    121000,
                    121500,
                    122000,
                ],
                "volume": [10_000] * (2 * len(dates)),
                "price_scale": [0] * len(dates) + [2] * len(dates),
            },
            schema=OHLCV_1D_SCHEMA,
        ),
        part_dir / "part.parquet",
    )
    pq.write_table(
        pa.table(
            {
                "symbol": ["BTWK1", "VNINDEX"],
                "exchange": ["HOSE", "HOSE"],
                "kind": ["stock", "index"],
                "price_scale": [0, 2],
                "status": ["listed", "listed"],
            },
            schema=INSTRUMENTS_SCHEMA,
        ),
        gold_dir / "instruments.parquet",
    )


def _sample_spec_json() -> str:
    return json.dumps(
        {
            "universe": {"kind": "symbol", "symbol": "BTWK1"},
            "from": "2030-01-02",
            "to": "2030-01-08",
            "timeframe": "1D",
            "entry": [
                {"left": {"kind": "price"}, "op": ">", "right": {"kind": "const", "value": 10_050}}
            ],
            "exit": [],
            "maxHoldDays": 2,
            "positionPctNav": 0.5,
            "maxPositions": 5,
            "initialCash": 100_000_000,
            "benchmark": "VNINDEX",
        }
    )


def _create_user(conn: psycopg.Connection) -> str:
    uid = str(uuid.uuid4())
    email = f"bt-worker-{uid[:8]}@test.local"
    conn.execute(
        """
        INSERT INTO users (id, email, password_hash, nickname, terms_accepted_at, email_verified_at)
        VALUES (%s, %s, 'hash', %s, now(), now())
        """,
        (uid, email, f"bt-{uid[:8]}"),
    )
    conn.commit()
    return uid


def _insert_queued_run(
    conn: psycopg.Connection,
    user_id: str,
    *,
    created_at: datetime.datetime | None = None,
) -> str:
    ts = created_at or datetime.datetime.now(datetime.UTC)
    row = conn.execute(
        """
        INSERT INTO backtest_runs (user_id, spec, resolved_symbols, warnings, status, created_at)
        VALUES (%s, %s::jsonb, %s, %s, 'queued', %s)
        RETURNING id
        """,
        (user_id, _sample_spec_json(), ["BTWK1"], [], ts),
    ).fetchone()
    assert row is not None
    conn.commit()
    return str(row[0])


def _cleanup_user(conn: psycopg.Connection, user_id: str) -> None:
    conn.execute("DELETE FROM notifications WHERE user_id = %s", (user_id,))
    conn.execute("DELETE FROM backtest_runs WHERE user_id = %s", (user_id,))
    conn.execute("DELETE FROM users WHERE id = %s", (user_id,))
    conn.commit()


@pytest.mark.db
def test_skip_locked_concurrent_claim_processes_each_run_once() -> None:
    with psycopg.connect(_db_url()) as setup_conn:
        user_id = _create_user(setup_conn)
        try:
            run_ids = {_insert_queued_run(setup_conn, user_id) for _ in range(4)}

            def _claim_all() -> list[str]:
                claimed: list[str] = []
                with psycopg.connect(_db_url()) as worker_conn:
                    while True:
                        run = claim_next_run(worker_conn)
                        if run is None:
                            break
                        if run.user_id == user_id:
                            claimed.append(run.id)
                return claimed

            with ThreadPoolExecutor(max_workers=2) as pool:
                f1 = pool.submit(_claim_all)
                f2 = pool.submit(_claim_all)
                c1, c2 = f1.result(), f2.result()

            assert set(c1).isdisjoint(set(c2))
            assert set(c1) | set(c2) == run_ids
        finally:
            _cleanup_user(setup_conn, user_id)


@pytest.mark.db
def test_process_run_success_writes_result_and_notification(tmp_path: Path) -> None:
    _seed_parquet(tmp_path)
    settings = _settings(tmp_path)
    published: list[tuple[str, str, str]] = []

    with psycopg.connect(_db_url()) as conn:
        user_id = _create_user(conn)
        try:
            run_id = _insert_queued_run(conn, user_id)
            run = claim_next_run(conn)
            assert run is not None and run.id == run_id

            status = process_run(
                conn,
                settings,
                run,
                publish_notification=lambda uid, nid, ntype: published.append((uid, nid, ntype)),
            )
            assert status == "done"

            run_row = conn.execute(
                "SELECT status, error, finished_at FROM backtest_runs WHERE id = %s",
                (run_id,),
            ).fetchone()
            assert run_row is not None
            assert run_row[0] == "done"
            assert run_row[1] is None
            assert run_row[2] is not None

            res_row = conn.execute(
                "SELECT equity, trades, metrics FROM backtest_results WHERE run_id = %s",
                (run_id,),
            ).fetchone()
            assert res_row is not None
            assert len(res_row[0]) == 5
            assert len(res_row[1]) == 1
            assert res_row[2]["tradeCount"] == 1

            notif_row = conn.execute(
                "SELECT id, type, payload, dedupe_key FROM notifications WHERE user_id = %s",
                (user_id,),
            ).fetchone()
            assert notif_row is not None
            assert notif_row[1] == "backtest_done"
            assert notif_row[2] == {"runId": run_id, "status": "done"}
            assert notif_row[3] == f"backtest:{run_id}"
            assert published == [(user_id, str(notif_row[0]), "backtest_done")]
        finally:
            _cleanup_user(conn, user_id)


@pytest.mark.db
def test_process_run_engine_error_marks_failed_and_notifies(tmp_path: Path) -> None:
    settings = _settings(tmp_path)

    def _boom(_run: Run, _settings: Settings, _costs: CostProvider) -> BacktestResult:
        raise RuntimeError("boom at postgres://user:secret@host/db")

    with psycopg.connect(_db_url()) as conn:
        user_id = _create_user(conn)
        try:
            run_id = _insert_queued_run(conn, user_id)
            run = claim_next_run(conn)
            assert run is not None

            status = process_run(conn, settings, run, runner=_boom)
            assert status == "failed"

            row = conn.execute(
                "SELECT status, error FROM backtest_runs WHERE id = %s",
                (run_id,),
            ).fetchone()
            assert row is not None
            assert row[0] == "failed"
            assert row[1] is not None
            assert "secret" not in row[1]
            assert "Traceback" not in row[1]

            notif = conn.execute(
                "SELECT type, payload FROM notifications WHERE user_id = %s",
                (user_id,),
            ).fetchone()
            assert notif is not None
            assert notif[0] == "backtest_done"
            assert notif[1] == {"runId": run_id, "status": "failed"}
        finally:
            _cleanup_user(conn, user_id)


@pytest.mark.db
def test_process_run_timeout_marks_failed_with_timeout_error(tmp_path: Path) -> None:
    settings = _settings(tmp_path)

    def _slow(_run: Run, _settings: Settings, _costs: CostProvider) -> BacktestResult:
        time.sleep(1.0)
        raise AssertionError("should have timed out")

    with psycopg.connect(_db_url()) as conn:
        user_id = _create_user(conn)
        try:
            run_id = _insert_queued_run(conn, user_id)
            run = claim_next_run(conn)
            assert run is not None

            status = process_run(conn, settings, run, timeout_seconds=0.05, runner=_slow)
            assert status == "failed"

            row = conn.execute(
                "SELECT status, error FROM backtest_runs WHERE id = %s",
                (run_id,),
            ).fetchone()
            assert row is not None
            assert row[0] == "failed"
            assert row[1] == "timeout"
        finally:
            _cleanup_user(conn, user_id)


@pytest.mark.db
def test_retention_deletes_oldest_result_beyond_20(tmp_path: Path) -> None:
    _seed_parquet(tmp_path)
    settings = _settings(tmp_path)

    with psycopg.connect(_db_url()) as conn:
        user_id = _create_user(conn)
        try:
            base = datetime.datetime(2030, 2, 1, 0, 0, tzinfo=datetime.UTC)
            created_ids: list[str] = []
            for idx in range(21):
                rid = _insert_queued_run(
                    conn, user_id, created_at=base + datetime.timedelta(minutes=idx)
                )
                created_ids.append(rid)

            for _ in range(21):
                run = claim_next_run(conn)
                assert run is not None
                assert process_run(conn, settings, run) == "done"

            remaining = conn.execute(
                """
                SELECT r.run_id
                FROM backtest_results r
                JOIN backtest_runs br ON br.id = r.run_id
                WHERE br.user_id = %s
                ORDER BY br.created_at ASC
                """,
                (user_id,),
            ).fetchall()
            remaining_ids = [str(row[0]) for row in remaining]
            assert len(remaining_ids) == 20
            assert created_ids[0] not in remaining_ids
            assert created_ids[1:] == remaining_ids
        finally:
            _cleanup_user(conn, user_id)
