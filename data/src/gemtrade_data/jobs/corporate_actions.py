import csv
import json
import math
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Any, Literal

import psycopg

from gemtrade_data.db.job_runs import JobOutcome

CorporateSource = Literal["dnse", "manual"]
# The DB CHECK still admits 'vnstock' (spike rows may linger in a dev DB); reconcile ignores them.
RECONCILED_SOURCES = ("dnse", "manual")
PrimarySource = Literal["dnse"]
DecisionStatus = Literal["confirmed", "single_source", "conflict", "manual"]

EXPECTED_HEADERS = [
    "symbol",
    "kind",
    "ex_date",
    "record_date",
    "payment_date",
    "cash_per_share",
    "ratio_numerator",
    "ratio_denominator",
    "note",
]
ALLOWED_KINDS = frozenset({"cash_dividend", "stock_dividend", "bonus_shares"})
EQUITY_ISSUE_KINDS = frozenset({"stock_dividend", "bonus_shares"})


@dataclass(frozen=True)
class Observation:
    source: CorporateSource
    symbol: str
    kind: str
    ex_date: date
    record_date: date | None
    payment_date: date | None
    cash_per_share: int | None
    ratio_numerator: int | None
    ratio_denominator: int | None
    raw: dict[str, Any]


@dataclass(frozen=True)
class Decision:
    status: DecisionStatus
    source: CorporateSource
    values: Observation | None
    reason: str | None


def normalize_ratio(num: int, den: int) -> tuple[int, int]:
    if num <= 0 or den <= 0:
        raise ValueError(f"Ratio numerator and denominator must be positive: {num}/{den}")
    divisor = math.gcd(num, den)
    return (num // divisor, den // divisor)


def cash_from_par_percent(pct: Decimal) -> int:
    scaled = pct * Decimal(100)
    if scaled != scaled.to_integral_value():
        raise ValueError(f"Par percent {pct} does not yield exact VND integer")
    return int(scaled)


def _normalized_signature(obs: Observation) -> tuple[str, int | None, tuple[int, int] | None]:
    kind_group = "equity_issue" if obs.kind in EQUITY_ISSUE_KINDS else obs.kind
    ratio = (
        normalize_ratio(obs.ratio_numerator, obs.ratio_denominator)
        if obs.ratio_numerator is not None and obs.ratio_denominator is not None
        else None
    )
    return (kind_group, obs.cash_per_share, ratio)


def _pick_payment_date(
    items: Sequence[Observation], primary_obs: Observation | None
) -> date | None:
    if primary_obs is not None and primary_obs.payment_date is not None:
        return primary_obs.payment_date
    dates = [o.payment_date for o in items if o.payment_date is not None]
    return max(dates) if dates else None


def reconcile_key(observations: Sequence[Observation], primary: PrimarySource) -> Decision:
    manuals = [o for o in observations if o.source == "manual"]
    if manuals:
        return Decision(status="manual", source="manual", values=manuals[-1], reason=None)

    non_manual = [o for o in observations if o.source != "manual"]
    if not non_manual:
        raise ValueError("reconcile_key requires at least one observation")
    if len(non_manual) == 1:
        only = non_manual[0]
        reason = None if only.source == primary else "waiting_non_primary"
        return Decision(status="single_source", source=only.source, values=only, reason=reason)

    primary_obs = next((o for o in non_manual if o.source == primary), None)
    base = primary_obs or non_manual[0]
    first_sig = _normalized_signature(non_manual[0])
    if any(_normalized_signature(o) != first_sig for o in non_manual[1:]):
        return Decision(status="conflict", source=primary, values=base, reason="conflict")
    payment_date = _pick_payment_date(non_manual, primary_obs)
    record_date = base.record_date or next(
        (o.record_date for o in non_manual if o.record_date is not None), None
    )
    merged = Observation(
        source=base.source,
        symbol=base.symbol,
        kind=base.kind,
        ex_date=base.ex_date,
        record_date=record_date,
        payment_date=payment_date,
        cash_per_share=base.cash_per_share,
        ratio_numerator=base.ratio_numerator,
        ratio_denominator=base.ratio_denominator,
        raw=base.raw,
    )
    return Decision(status="confirmed", source=primary, values=merged, reason=None)


def _parse_date(raw: str, line_no: int, col: str, *, required: bool) -> date | None:
    val = raw.strip()
    if not val:
        if required:
            raise ValueError(f"line {line_no} column {col}: required date is missing")
        return None
    try:
        return date.fromisoformat(val)
    except ValueError as exc:
        raise ValueError(f"line {line_no} column {col}: invalid ISO date {val!r}") from exc


def _parse_int(raw: str, line_no: int, col: str) -> int | None:
    val = raw.strip()
    if not val:
        return None
    try:
        return int(val)
    except ValueError as exc:
        raise ValueError(f"line {line_no} column {col}: invalid integer {val!r}") from exc


def read_corporate_actions(path: Path) -> list[Observation]:
    with path.open("r", encoding="utf-8", newline="") as handle:
        reader = csv.reader(handle)
        header = next(reader, None)
        if header != EXPECTED_HEADERS:
            raise ValueError(f"line 1 column header: expected {EXPECTED_HEADERS}, got {header}")
        observations: list[Observation] = []
        for line_no, raw_row in enumerate(reader, start=2):
            if not raw_row or all(not cell.strip() for cell in raw_row):
                continue
            if len(raw_row) != len(EXPECTED_HEADERS):
                raise ValueError(
                    f"line {line_no} column row: "
                    f"expected {len(EXPECTED_HEADERS)} columns, got {len(raw_row)}"
                )
            row = dict(zip(EXPECTED_HEADERS, raw_row, strict=True))
            symbol = row["symbol"].strip().upper()
            if not symbol:
                raise ValueError(f"line {line_no} column symbol: symbol is required")
            kind = row["kind"].strip()
            if kind not in ALLOWED_KINDS:
                raise ValueError(f"line {line_no} column kind: unknown kind {kind!r}")
            ex_date = _parse_date(row["ex_date"], line_no, "ex_date", required=True)
            assert ex_date is not None
            rec_date = _parse_date(row["record_date"], line_no, "record_date", required=False)
            pay_date = _parse_date(row["payment_date"], line_no, "payment_date", required=False)
            ratio_num = _parse_int(row["ratio_numerator"], line_no, "ratio_numerator")
            ratio_den = _parse_int(row["ratio_denominator"], line_no, "ratio_denominator")
            observations.append(
                Observation(
                    source="manual",
                    symbol=symbol,
                    kind=kind,
                    ex_date=ex_date,
                    record_date=rec_date,
                    payment_date=pay_date,
                    cash_per_share=_parse_int(row["cash_per_share"], line_no, "cash_per_share"),
                    ratio_numerator=ratio_num,
                    ratio_denominator=ratio_den,
                    raw=row,
                )
            )
        return observations


def upsert_observations(conn: psycopg.Connection, rows: Sequence[Observation]) -> int:
    if not rows:
        return 0
    with conn.cursor() as cur:
        cur.executemany(
            """
            INSERT INTO corporate_action_observations (
                source, symbol, kind, ex_date, record_date, payment_date,
                cash_per_share, ratio_numerator, ratio_denominator, raw
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb)
            ON CONFLICT (source, symbol, kind_class, ex_date) DO UPDATE SET
                kind = EXCLUDED.kind,
                record_date = EXCLUDED.record_date,
                payment_date = EXCLUDED.payment_date,
                cash_per_share = EXCLUDED.cash_per_share,
                ratio_numerator = EXCLUDED.ratio_numerator,
                ratio_denominator = EXCLUDED.ratio_denominator,
                raw = EXCLUDED.raw,
                observed_at = now()
            """,
            [
                (
                    row.source,
                    row.symbol,
                    row.kind,
                    row.ex_date,
                    row.record_date,
                    row.payment_date,
                    row.cash_per_share,
                    row.ratio_numerator,
                    row.ratio_denominator,
                    json.dumps(row.raw),
                )
                for row in rows
            ],
        )
    return len(rows)


def _load_primary_source(conn: psycopg.Connection, ex_date: date) -> PrimarySource:
    """CORPORATE.primarySource effective on the ex-date, the same lookup TS applies with."""
    row = conn.execute(
        """
        SELECT params->>'primarySource'
        FROM market_rule_sets
        WHERE scope = 'CORPORATE' AND effective_from <= %s
        ORDER BY effective_from DESC
        LIMIT 1
        """,
        (ex_date,),
    ).fetchone()
    if row is None or row[0] != "dnse":
        raise LookupError(
            "no CORPORATE rule set with a valid primarySource is effective on"
            f" {ex_date.isoformat()}; seed market_rule_sets before reconciling corporate actions"
        )
    primary: PrimarySource = row[0]
    return primary


def _row_to_observation(row: tuple[Any, ...]) -> Observation:
    return Observation(
        source=row[0],
        symbol=row[1],
        kind=row[2],
        ex_date=row[3],
        record_date=row[4],
        payment_date=row[5],
        cash_per_share=row[6],
        ratio_numerator=row[7],
        ratio_denominator=row[8],
        raw=row[9] if isinstance(row[9], dict) else {},
    )


def _values_differ(existing: tuple[Any, ...], values: Observation) -> bool:
    payment_date = values.payment_date if values.kind == "cash_dividend" else None
    return bool(
        existing[0] != values.record_date
        or existing[1] != payment_date
        or existing[2] != values.cash_per_share
        or existing[3] != values.ratio_numerator
        or existing[4] != values.ratio_denominator
    )


def reconcile_corporate_actions(
    conn: psycopg.Connection, keys: Sequence[tuple[str, str, date]]
) -> JobOutcome:
    grouped: dict[tuple[str, date, str], set[str]] = defaultdict(set)
    for symbol, kind, ex_date in keys:
        group_kind = "equity_issue" if kind in EQUITY_ISSUE_KINDS else kind
        grouped[(symbol, ex_date, group_kind)].add(kind)

    alerts: list[dict[str, str]] = []
    upserted = 0

    for symbol, ex_date, group_kind in sorted(grouped):
        target_kinds = (
            tuple(sorted(EQUITY_ISSUE_KINDS)) if group_kind == "equity_issue" else (group_kind,)
        )
        obs_rows = conn.execute(
            """
            SELECT source, symbol, kind, ex_date, record_date, payment_date,
                   cash_per_share, ratio_numerator, ratio_denominator, raw
            FROM corporate_action_observations
            WHERE symbol = %s AND ex_date = %s AND kind = ANY(%s) AND source = ANY(%s)
            """,
            (symbol, ex_date, list(target_kinds), list(RECONCILED_SOURCES)),
        ).fetchall()
        if not obs_rows:
            continue
        primary = _load_primary_source(conn, ex_date)
        decision = reconcile_key([_row_to_observation(r) for r in obs_rows], primary)
        if decision.reason in ("conflict", "waiting_non_primary"):
            alerts.append(
                {"symbol": symbol, "ex_date": ex_date.isoformat(), "reason": decision.reason}
            )
        if decision.values is None:
            continue

        val = decision.values
        kind_class = "cash" if val.kind == "cash_dividend" else "shares"
        payment_date = val.payment_date if val.kind == "cash_dividend" else None
        # An action counts as applied once any account was credited: a crash mid-apply leaves
        # ca: journals with applied_at still NULL, and rewriting it would pay accounts differently.
        existing = conn.execute(
            """
            SELECT ca.record_date, ca.payment_date, ca.cash_per_share,
                   ca.ratio_numerator, ca.ratio_denominator,
                   ca.applied_at IS NOT NULL OR EXISTS (
                       SELECT 1 FROM ledger_journals lj
                       WHERE lj.ref_type = 'corporate_action' AND lj.ref_id = ca.id::text
                   ) AS has_applied
            FROM corporate_actions ca
            WHERE ca.symbol = %s AND ca.kind_class = %s AND ca.ex_date = %s
            """,
            (val.symbol, kind_class, val.ex_date),
        ).fetchone()
        if existing is not None and existing[5]:
            if _values_differ(existing, val):
                alerts.append(
                    {
                        "symbol": val.symbol,
                        "ex_date": val.ex_date.isoformat(),
                        "reason": "changed_after_apply",
                    }
                )
            continue

        raw_note = val.raw.get("note")
        note = raw_note.strip() or None if isinstance(raw_note, str) else None
        conn.execute(
            """
            INSERT INTO corporate_actions (
                symbol, kind, ex_date, record_date, payment_date,
                cash_per_share, ratio_numerator, ratio_denominator, status, source, note
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (symbol, kind_class, ex_date) DO UPDATE SET
                kind = EXCLUDED.kind,
                record_date = EXCLUDED.record_date,
                payment_date = EXCLUDED.payment_date,
                cash_per_share = EXCLUDED.cash_per_share,
                ratio_numerator = EXCLUDED.ratio_numerator,
                ratio_denominator = EXCLUDED.ratio_denominator,
                status = EXCLUDED.status,
                source = EXCLUDED.source,
                note = EXCLUDED.note,
                reconciled_at = now()
            """,
            (
                val.symbol,
                val.kind,
                val.ex_date,
                val.record_date,
                payment_date,
                val.cash_per_share,
                val.ratio_numerator,
                val.ratio_denominator,
                decision.status,
                decision.source,
                note,
            ),
        )
        upserted += 1

    return JobOutcome(
        status="partial" if alerts else "success",
        rows=upserted,
        detail={"alerts": alerts},
    )
