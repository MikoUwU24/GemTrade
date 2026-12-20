"""Season standings per market with BR-93 eligibility and drawdown tie-breaks (F-18, BR-199)."""

from __future__ import annotations

import datetime
import logging
from dataclasses import dataclass
from decimal import Decimal

import psycopg
from psycopg.pq import TransactionStatus

from gemtrade_data.db.job_runs import JobOutcome

logger = logging.getLogger(__name__)

MIN_FILLS = 5
MIN_SYMBOLS = 3
ZERO = Decimal("0")
ONE = Decimal("1")

_ACTIVE_SEASONS_SQL = """
SELECT s.id::text, s.starts_on, s.ends_on
FROM public.seasons s
WHERE s.market = %s
  AND s.cancelled_at IS NULL
  AND s.starts_on <= %s
  AND (
    %s <= s.ends_on
    OR NOT EXISTS (
      SELECT 1
      FROM public.season_standings ss
      WHERE ss.season_id = s.id
        AND ss.date >= s.ends_on
        AND ss.date <> %s
    )
  )
ORDER BY s.id
"""

_SEASON_ENTRIES_SQL = """
SELECT user_id::text, account_id::text, status
FROM public.season_entries
WHERE season_id = %s
ORDER BY user_id
"""

_NAV_SERIES_SQL = """
SELECT account_id::text, date, nav, net_flow, twr_index
FROM public.portfolio_nav_daily
WHERE account_id = ANY(%s::uuid[])
  AND date >= %s
  AND date <= %s
ORDER BY account_id, date ASC
"""

_FILL_STATS_SQL = """
SELECT o.account_id::text,
       COUNT(f.id)::int AS fill_count,
       COUNT(DISTINCT o.symbol)::int AS symbol_count
FROM public.fills f
JOIN public.orders o ON o.id = f.order_id
JOIN public.instruments i ON i.symbol = o.symbol AND i.market = %s
WHERE o.account_id = ANY(%s::uuid[])
  AND o.trading_date >= %s
  AND o.trading_date <= %s
GROUP BY o.account_id
"""

_UPSERT_STANDINGS_SQL = """
INSERT INTO public.season_standings (
    season_id, date, user_id, account_id, rank, twr, max_drawdown,
    fill_count, symbol_count, eligible
)
VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
ON CONFLICT (season_id, date, user_id) DO UPDATE SET
    account_id = EXCLUDED.account_id,
    rank = EXCLUDED.rank,
    twr = EXCLUDED.twr,
    max_drawdown = EXCLUDED.max_drawdown,
    fill_count = EXCLUDED.fill_count,
    symbol_count = EXCLUDED.symbol_count,
    eligible = EXCLUDED.eligible
"""


@dataclass(frozen=True, slots=True)
class _SeasonWindow:
    season_id: str
    starts_on: datetime.date
    ends_on: datetime.date


@dataclass(frozen=True, slots=True)
class _EntryRow:
    user_id: str
    account_id: str
    status: str


@dataclass(frozen=True, slots=True)
class _NavPointRow:
    date: datetime.date
    nav: Decimal
    net_flow: Decimal
    twr_index: Decimal


@dataclass(frozen=True, slots=True)
class _StandingDraft:
    season_id: str
    date: datetime.date
    user_id: str
    account_id: str
    twr: Decimal
    max_drawdown: Decimal
    fill_count: int
    symbol_count: int
    eligible: bool


@dataclass(frozen=True, slots=True)
class _StandingRow:
    season_id: str
    date: datetime.date
    user_id: str
    account_id: str
    rank: int | None
    twr: Decimal
    max_drawdown: Decimal
    fill_count: int
    symbol_count: int
    eligible: bool


def _load_target_seasons(
    conn: psycopg.Connection, trading_date: datetime.date, market: str
) -> list[_SeasonWindow]:
    rows = conn.execute(
        _ACTIVE_SEASONS_SQL, (market, trading_date, trading_date, trading_date)
    ).fetchall()
    return [
        _SeasonWindow(season_id=str(season_id), starts_on=starts_on, ends_on=ends_on)
        for season_id, starts_on, ends_on in rows
    ]


def _load_entries(conn: psycopg.Connection, season_id: str) -> list[_EntryRow]:
    rows = conn.execute(_SEASON_ENTRIES_SQL, (season_id,)).fetchall()
    return [
        _EntryRow(user_id=str(user_id), account_id=str(account_id), status=str(status))
        for user_id, account_id, status in rows
    ]


def _load_nav_series(
    conn: psycopg.Connection,
    account_ids: list[str],
    starts_on: datetime.date,
    cutoff_date: datetime.date,
) -> dict[str, list[_NavPointRow]]:
    if not account_ids:
        return {}
    rows = conn.execute(_NAV_SERIES_SQL, (account_ids, starts_on, cutoff_date)).fetchall()
    by_account: dict[str, list[_NavPointRow]] = {}
    for account_id, day, nav, net_flow, twr_index in rows:
        by_account.setdefault(str(account_id), []).append(
            _NavPointRow(
                date=day,
                nav=Decimal(nav),
                net_flow=Decimal(net_flow),
                twr_index=Decimal(twr_index),
            )
        )
    return by_account


def _load_fill_stats(
    conn: psycopg.Connection,
    account_ids: list[str],
    *,
    market: str,
    window: tuple[datetime.date, datetime.date],
) -> dict[str, tuple[int, int]]:
    if not account_ids:
        return {}
    rows = conn.execute(_FILL_STATS_SQL, (market, account_ids, *window)).fetchall()
    return {
        str(account_id): (int(fill_count), int(symbol_count))
        for account_id, fill_count, symbol_count in rows
    }


def _compute_entry_metrics(
    account_id: str, nav_rows: list[_NavPointRow]
) -> tuple[Decimal, Decimal]:
    if not nav_rows:
        logger.warning(
            "season_standings: no portfolio_nav_daily rows for account_id=%s; "
            "defaulting twr=0, max_drawdown=0",
            account_id,
        )
        return ZERO, ZERO
    twr = nav_rows[-1].twr_index - ONE
    # Anchor peak at 1.0 (opening initial_cash before day 1) so day-1 losses are captured (C4).
    peak = ONE
    max_drawdown = ZERO
    for row in nav_rows:
        if row.nav <= ZERO or row.twr_index <= ZERO:
            logger.warning(
                "season_standings: non-positive nav/twr_index for account_id=%s on %s; "
                "recording max_drawdown=1",
                account_id,
                row.date.isoformat(),
            )
            return twr, ONE
        if row.twr_index > peak:
            peak = row.twr_index
        drawdown = (peak - row.twr_index) / peak
        if drawdown > max_drawdown:
            max_drawdown = drawdown
    return twr, max_drawdown


def _rank_key(draft: _StandingDraft) -> tuple[Decimal, Decimal, str]:
    """Highest TWR first, ties broken by smaller abs(max_drawdown), then user_id.

    Keep in sync with apps/api/src/seasons/queries.ts:recomputeLatestSeasonStandings.
    """
    return (-draft.twr, abs(draft.max_drawdown), draft.user_id)


def _rank_season_drafts(drafts: list[_StandingDraft]) -> tuple[list[_StandingRow], int]:
    eligible_drafts = sorted((d for d in drafts if d.eligible), key=_rank_key)
    rank_by_user = {draft.user_id: idx for idx, draft in enumerate(eligible_drafts, start=1)}
    rows = [
        _StandingRow(
            season_id=draft.season_id,
            date=draft.date,
            user_id=draft.user_id,
            account_id=draft.account_id,
            rank=rank_by_user.get(draft.user_id),
            twr=draft.twr,
            max_drawdown=draft.max_drawdown,
            fill_count=draft.fill_count,
            symbol_count=draft.symbol_count,
            eligible=draft.eligible,
        )
        for draft in drafts
    ]
    return rows, len(eligible_drafts)


def _upsert_standings(conn: psycopg.Connection, rows: list[_StandingRow]) -> None:
    if not rows:
        return
    with conn.cursor() as cur:
        cur.executemany(
            _UPSERT_STANDINGS_SQL,
            [
                (
                    row.season_id,
                    row.date,
                    row.user_id,
                    row.account_id,
                    row.rank,
                    row.twr,
                    row.max_drawdown,
                    row.fill_count,
                    row.symbol_count,
                    row.eligible,
                )
                for row in rows
            ],
        )


def compute_season_standings(
    conn: psycopg.Connection, trading_date: datetime.date, *, market: str = "vn"
) -> JobOutcome:
    """Upsert the standings of one market's running and newly finished seasons (BR-93, BR-199)."""
    if conn.info.transaction_status == TransactionStatus.IDLE:
        conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
    seasons = _load_target_seasons(conn, trading_date, market)
    if not seasons:
        return JobOutcome(
            rows=0, status="success", detail={"seasons": 0, "entries": 0, "ranked": 0}
        )

    all_rows: list[_StandingRow] = []
    total_ranked = 0

    for season in seasons:
        entries = _load_entries(conn, season.season_id)
        if not entries:
            continue
        cutoff_date = min(trading_date, season.ends_on)
        account_ids = [entry.account_id for entry in entries]
        nav_by_account = _load_nav_series(conn, account_ids, season.starts_on, cutoff_date)
        fills_by_account = _load_fill_stats(
            conn, account_ids, market=market, window=(season.starts_on, cutoff_date)
        )

        drafts: list[_StandingDraft] = []
        for entry in entries:
            twr, max_dd = _compute_entry_metrics(
                entry.account_id, nav_by_account.get(entry.account_id, [])
            )
            fill_count, symbol_count = fills_by_account.get(entry.account_id, (0, 0))
            eligible = (
                fill_count >= MIN_FILLS and symbol_count >= MIN_SYMBOLS and entry.status == "active"
            )
            drafts.append(
                _StandingDraft(
                    season_id=season.season_id,
                    date=trading_date,
                    user_id=entry.user_id,
                    account_id=entry.account_id,
                    twr=twr,
                    max_drawdown=max_dd,
                    fill_count=fill_count,
                    symbol_count=symbol_count,
                    eligible=eligible,
                )
            )

        ranked_rows, ranked_count = _rank_season_drafts(drafts)
        all_rows.extend(ranked_rows)
        total_ranked += ranked_count

    _upsert_standings(conn, all_rows)
    return JobOutcome(
        rows=len(all_rows),
        status="success",
        detail={"seasons": len(seasons), "entries": len(all_rows), "ranked": total_ranked},
    )
