"""F-22 volume spike baseline (S12 R8).

For each symbol and each 5-minute mark of the session (minutes since 09:00 VN), the average
cumulative volume through the end of that 5-minute bucket over the last 20 sessions up to and
including the run date (the nightly run after the close serves the next session). A symbol
needs bars on all 20 sessions to get a profile. Each run replaces only VN profiles.
"""

from datetime import date

import psycopg

from gemtrade_data.db.job_runs import JobOutcome

JOB_NAME = "compute_volume_profiles"
VOLUME_PROFILE_SESSIONS = 20
VOLUME_PROFILE_STEP_MINUTES = 5
LAST_MARK_MINUTES = 345  # 14:45 VN, the ATC close
LOOKBACK_DAYS = 60

_SESSIONS = """
SELECT DISTINCT (m.ts AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS day
FROM ohlcv_1m m
JOIN instruments i ON i.symbol = m.symbol
WHERE i.market = 'vn'
  AND m.ts < ((%(d)s::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
  AND m.ts >= ((%(d)s::date - %(lookback)s)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
ORDER BY day DESC
LIMIT %(sessions)s
"""

_PROFILE = """
INSERT INTO volume_profiles (symbol, minute_of_session, avg_cum_volume, sessions, computed_for)
WITH bars AS (
  SELECT m.symbol,
         (m.ts AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS day,
         (extract(epoch FROM (m.ts AT TIME ZONE 'Asia/Ho_Chi_Minh')::time - time '09:00') / 60)::int
           AS minute,
         m.volume
  FROM ohlcv_1m m
  JOIN instruments i ON i.symbol = m.symbol
  WHERE i.market = 'vn'
    AND m.ts >= (%(first)s::date)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'
    AND m.ts < ((%(last)s::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
), session_bars AS (
  SELECT * FROM bars WHERE day = ANY(%(days)s) AND minute >= 0 AND minute <= %(last_mark)s + 4
), buckets AS (
  SELECT symbol, day, (minute / %(step)s) * %(step)s AS mark, sum(volume) AS volume
  FROM session_bars GROUP BY symbol, day, (minute / %(step)s) * %(step)s
), sessions AS (
  SELECT DISTINCT symbol, day FROM session_bars
), grid AS (
  SELECT s.symbol, s.day, m.mark
  FROM sessions s CROSS JOIN generate_series(0, %(last_mark)s, %(step)s) AS m(mark)
), cumulative AS (
  SELECT g.symbol, g.day, g.mark,
         sum(coalesce(b.volume, 0)) OVER (PARTITION BY g.symbol, g.day ORDER BY g.mark) AS cum
  FROM grid g LEFT JOIN buckets b USING (symbol, day, mark)
)
SELECT symbol, mark, round(avg(cum))::bigint, count(*), %(d)s::date
FROM cumulative
GROUP BY symbol, mark
HAVING count(*) >= %(sessions)s
"""


def compute_volume_profiles(conn: psycopg.Connection, trading_date: date) -> JobOutcome:
    days = [
        row[0]
        for row in conn.execute(
            _SESSIONS,
            {"d": trading_date, "lookback": LOOKBACK_DAYS, "sessions": VOLUME_PROFILE_SESSIONS},
        ).fetchall()
    ]
    conn.execute(
        "DELETE FROM volume_profiles p "
        "WHERE NOT EXISTS ("
        "SELECT 1 FROM instruments i WHERE i.symbol = p.symbol AND i.market <> 'vn'"
        ")"
    )
    if len(days) < VOLUME_PROFILE_SESSIONS:
        return JobOutcome(rows=0, status="success", detail={"sessions": len(days), "symbols": 0})
    cursor = conn.execute(
        _PROFILE,
        {
            "d": trading_date,
            "first": min(days),
            "last": max(days),
            "days": days,
            "sessions": VOLUME_PROFILE_SESSIONS,
            "step": VOLUME_PROFILE_STEP_MINUTES,
            "last_mark": LAST_MARK_MINUTES,
        },
    )
    rows = cursor.rowcount
    symbols = conn.execute(
        "SELECT count(DISTINCT symbol) FROM volume_profiles "
        "JOIN instruments USING (symbol) WHERE market = 'vn'"
    ).fetchone()
    detail: dict[str, object] = {
        "sessions": len(days),
        "symbols": 0 if symbols is None else symbols[0],
    }
    return JobOutcome(rows=rows, status="success", detail=detail)
