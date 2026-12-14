"""US splits and cash dividends from Yahoo chart events into `corporate_actions` (RF15)."""

from __future__ import annotations

import logging
import math
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import ROUND_DOWN, Decimal

import psycopg

from gemtrade_data.international.yahoo_client import YahooChart, YahooDividend, YahooSplit

logger = logging.getLogger(__name__)

YAHOO_CORPORATE_SOURCE = "yahoo"
# I5 (owner ruling 2026-12-14): the per-share rate is stored in 1/10,000 USD, i.e. cents x 10^2,
# and each holding is paid floor(qty x rate / 100) cents by the worker.
_RATE_UNITS_PER_DOLLAR = Decimal(10_000)
US_DIVIDEND_RATE_SCALE = 2
_CORPORATE_US_SCOPE = "CORPORATE_US"

_FALLBACK_DAYS_SQL = """
SELECT (params->>'cashPaymentFallbackDays')::int
FROM market_rule_sets
WHERE scope = %s AND effective_from <= %s
ORDER BY effective_from DESC
LIMIT 1
"""

# A row that was applied, or that a human or another source owns, is never rewritten.
_UPSERT_SQL = """
INSERT INTO corporate_actions (
    symbol, kind, ex_date, payment_date,
    cash_per_share, cash_per_share_scale, ratio_numerator, ratio_denominator, status, source
)
VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'single_source', 'yahoo')
ON CONFLICT (symbol, kind_class, ex_date) DO UPDATE SET
    payment_date = EXCLUDED.payment_date,
    cash_per_share = EXCLUDED.cash_per_share,
    cash_per_share_scale = EXCLUDED.cash_per_share_scale,
    ratio_numerator = EXCLUDED.ratio_numerator,
    ratio_denominator = EXCLUDED.ratio_denominator,
    reconciled_at = now()
WHERE corporate_actions.applied_at IS NULL
  AND corporate_actions.source = 'yahoo'
"""


class MissingRuleSetError(LookupError):
    """No `CORPORATE_US` rule set is effective on the ex-date."""


@dataclass(frozen=True, slots=True)
class UsCorporateActionsOutcome:
    """Rows offered to the upsert and events skipped as unrepresentable."""

    written: int
    skipped: int


def _payment_fallback_days(conn: psycopg.Connection, ex_date: date) -> int:
    row = conn.execute(_FALLBACK_DAYS_SQL, (_CORPORATE_US_SCOPE, ex_date)).fetchone()
    if row is None or row[0] is None:
        raise MissingRuleSetError(
            f"no {_CORPORATE_US_SCOPE} rule set is effective on {ex_date.isoformat()}; "
            "seed market_rule_sets before ingesting US corporate actions"
        )
    return int(row[0])


def dividend_rate_1e4(amount: Decimal) -> int:
    """Yahoo dollars (already `Decimal(str(x))`) to 1/10,000 USD, rounded toward zero."""
    return int((amount * _RATE_UNITS_PER_DOLLAR).quantize(Decimal(1), rounding=ROUND_DOWN))


def _whole_ratio(split: YahooSplit) -> tuple[int, int] | None:
    if split.numerator != split.numerator.to_integral_value():
        return None
    if split.denominator != split.denominator.to_integral_value():
        return None
    numerator, denominator = int(split.numerator), int(split.denominator)
    if numerator <= 0 or denominator <= 0:
        return None
    divisor = math.gcd(numerator, denominator)
    return numerator // divisor, denominator // divisor


def _write_dividend(conn: psycopg.Connection, symbol: str, dividend: YahooDividend) -> bool:
    rate = dividend_rate_1e4(dividend.amount)
    if rate <= 0:
        logger.warning(
            "skipping Yahoo dividend for %s on %s: %s USD is below 1/10,000 USD",
            symbol,
            dividend.ex_date.isoformat(),
            dividend.amount,
        )
        return False
    payment_date = dividend.ex_date + timedelta(days=_payment_fallback_days(conn, dividend.ex_date))
    conn.execute(
        _UPSERT_SQL,
        (
            symbol,
            "cash_dividend",
            dividend.ex_date,
            payment_date,
            rate,
            US_DIVIDEND_RATE_SCALE,
            None,
            None,
        ),
    )
    return True


def _write_split(conn: psycopg.Connection, symbol: str, split: YahooSplit) -> bool:
    ratio = _whole_ratio(split)
    if ratio is None or ratio[0] == ratio[1]:
        logger.warning(
            "skipping Yahoo split for %s on %s: ratio %s/%s is not a whole-number ratio",
            symbol,
            split.ex_date.isoformat(),
            split.numerator,
            split.denominator,
        )
        return False
    conn.execute(
        _UPSERT_SQL,
        (symbol, "split", split.ex_date, None, None, 0, ratio[0], ratio[1]),
    )
    return True


def ingest_us_corporate_actions(
    conn: psycopg.Connection, *, symbol: str, chart: YahooChart
) -> UsCorporateActionsOutcome:
    """Upsert the chart's dividends and splits as `source='yahoo'`, `single_source` rows.

    Yahoo has no dividend payment date, so payment is the ex-date plus the
    `CORPORATE_US.cashPaymentFallbackDays` calendar days. The caller owns the transaction.
    """
    written = 0
    skipped = 0
    for dividend in chart.dividends:
        if _write_dividend(conn, symbol, dividend):
            written += 1
        else:
            skipped += 1
    for split in chart.splits:
        if _write_split(conn, symbol, split):
            written += 1
        else:
            skipped += 1
    return UsCorporateActionsOutcome(written=written, skipped=skipped)
