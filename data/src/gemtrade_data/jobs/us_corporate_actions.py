"""Splits and cash dividends from Yahoo chart events into `corporate_actions` (RF15, BR-194).

US rows use the `CORPORATE_US` rule set; XETRA, LSE, Paris and TSE rows use `CORPORATE_INTL`.
"""

from __future__ import annotations

import logging
import math
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import ROUND_DOWN, Decimal

import psycopg

from gemtrade_data.international.markets import (
    EU_JP_MARKETS,
    INTERNATIONAL_MARKETS,
    PENCE_CURRENCY,
    quote_units,
)
from gemtrade_data.international.yahoo_client import YahooChart, YahooDividend, YahooSplit

logger = logging.getLogger(__name__)

YAHOO_CORPORATE_SOURCE = "yahoo"
# I5 (owner ruling 2026-12-14): the per-share rate is stored in wallet minor units x 10^2
# (1/10,000 USD for the US) and each holding is paid floor(qty x rate / 100) minor units.
_RATE_UNITS_PER_MINOR_UNIT = 100
US_DIVIDEND_RATE_SCALE = 2
_CORPORATE_US_SCOPE = "CORPORATE_US"
_CORPORATE_INTL_SCOPE = "CORPORATE_INTL"
# Yen has no minor unit, and a pence quote is already in minor units.
_MINOR_UNIT_QUOTES = frozenset({"JPY", PENCE_CURRENCY})
_MINOR_UNITS_PER_MAJOR = 100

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
    """No corporate-action rule set of the market's scope is effective on the ex-date."""


@dataclass(frozen=True, slots=True)
class DividendUnits:
    """How a Yahoo dividend amount becomes a stored rate, and which rule set dates its payment."""

    scope: str
    minor_units_per_amount_unit: int
    currency: str


US_DIVIDEND_UNITS = DividendUnits(_CORPORATE_US_SCOPE, _MINOR_UNITS_PER_MAJOR, "USD")


@dataclass(frozen=True, slots=True)
class UsCorporateActionsOutcome:
    """Rows offered to the upsert and events skipped as unrepresentable."""

    written: int
    skipped: int


def _payment_fallback_days(conn: psycopg.Connection, ex_date: date, scope: str) -> int:
    row = conn.execute(_FALLBACK_DAYS_SQL, (scope, ex_date)).fetchone()
    if row is None or row[0] is None:
        raise MissingRuleSetError(
            f"no {scope} rule set is effective on {ex_date.isoformat()}; "
            "seed market_rule_sets before ingesting corporate actions"
        )
    return int(row[0])


def market_dividend_units(
    market: str, chart_currency: str | None, *, wallet_currency: str | None = None
) -> DividendUnits:
    """Dividend units of an XETRA/LSE/Paris/TSE chart; `.L` charts may quote pence (`GBp`).

    `wallet_currency` is the symbol's own currency; it defaults to the market's.
    """
    if market not in EU_JP_MARKETS:
        raise ValueError(f"unsupported market {market!r}; expected one of {EU_JP_MARKETS}")
    wallet_currency = wallet_currency or INTERNATIONAL_MARKETS[market].currency
    accepted = {wallet_currency, PENCE_CURRENCY} if wallet_currency == "GBP" else {wallet_currency}
    if chart_currency not in accepted:
        raise ValueError(
            f"Yahoo chart currency {chart_currency!r} does not match the {market} wallet "
            f"currency {wallet_currency}; check the symbol mapping"
        )
    per_unit = 1 if chart_currency in _MINOR_UNIT_QUOTES else _MINOR_UNITS_PER_MAJOR
    return DividendUnits(_CORPORATE_INTL_SCOPE, per_unit, chart_currency)


def dividend_rate_1e4(amount: Decimal) -> int:
    """Yahoo dollars (already `Decimal(str(x))`) to 1/10,000 USD, rounded toward zero."""
    return _dividend_rate(amount, US_DIVIDEND_UNITS)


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


def _dividend_rate(amount: Decimal, units: DividendUnits) -> int:
    scale = units.minor_units_per_amount_unit * _RATE_UNITS_PER_MINOR_UNIT
    return int((amount * scale).quantize(Decimal(1), rounding=ROUND_DOWN))


def _write_dividend(
    conn: psycopg.Connection, symbol: str, dividend: YahooDividend, units: DividendUnits
) -> bool:
    rate = _dividend_rate(dividend.amount, units)
    if rate <= 0:
        logger.warning(
            "skipping Yahoo dividend for %s on %s: %s %s is below the stored rate unit",
            symbol,
            dividend.ex_date.isoformat(),
            dividend.amount,
            units.currency,
        )
        return False
    fallback_days = _payment_fallback_days(conn, dividend.ex_date, units.scope)
    payment_date = dividend.ex_date + timedelta(days=fallback_days)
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
    return _ingest_events(conn, symbol=symbol, chart=chart, units=US_DIVIDEND_UNITS)


def ingest_market_corporate_actions(
    conn: psycopg.Connection, *, market: str, symbol: str, chart: YahooChart
) -> UsCorporateActionsOutcome:
    """XETRA/LSE/Paris/TSE events; payment falls back on `CORPORATE_INTL` days (BR-194, BR-195)."""
    units = market_dividend_units(
        market, chart.currency, wallet_currency=quote_units(symbol).currency
    )
    return _ingest_events(conn, symbol=symbol, chart=chart, units=units)


def _ingest_events(
    conn: psycopg.Connection, *, symbol: str, chart: YahooChart, units: DividendUnits
) -> UsCorporateActionsOutcome:
    written = 0
    skipped = 0
    for dividend in chart.dividends:
        if _write_dividend(conn, symbol, dividend, units):
            written += 1
        else:
            skipped += 1
    for split in chart.splits:
        if _write_split(conn, symbol, split):
            written += 1
        else:
            skipped += 1
    return UsCorporateActionsOutcome(written=written, skipped=skipped)
