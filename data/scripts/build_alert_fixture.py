"""Generate `data/tests/fixtures/alerts/fpt_1m_rsi_dip.jsonl` for P5 replay alert tests.

Derivation:
- Source series: `packages/contracts/fixtures/indicators/rsi.json`, case `long-vnd-14`,
  slice `[45:110]` (65 one-minute bars).
- Rescaling: linear affine map into `[44_000, 46_000]` VND (integer VND, priceScale=0).
  Because RSI depends only on positive price differences, affine rescaling preserves the
  RSI(14) trajectory up to integer rounding; we verify the rounded integer closes directly
  with `gemtrade_data.indicators.reference.ref_rsi`.
- Warm-up & qualification: RSI(14) warm-up is `3 * 14 = 42` bars (`index >= 41`).
  Bar 41 starts above 30, bar 43 dips below 30, and bars 47..64 remain below 30 for 18
  consecutive bars — giving multiple qualifying bars even under `cooldown_sec = 300`.
- Tick synthesis: 3 ticks per minute on `2030-05-06` VN time (`09:15:00+07:00` onwards,
  i.e. `02:15:00Z`), at `+5s` (open), `+30s` (intra-bar high/low), and `+55s` (exact close).
"""

from __future__ import annotations

import datetime
import json
from pathlib import Path

from gemtrade_data.contracts._generated import Side, Tick
from gemtrade_data.indicators.reference import ref_rsi, ref_warmup_bars

REPO_ROOT = Path(__file__).resolve().parents[2]
RSI_FIXTURE_PATH = REPO_ROOT / "packages" / "contracts" / "fixtures" / "indicators" / "rsi.json"
OUTPUT_PATH = REPO_ROOT / "data" / "tests" / "fixtures" / "alerts" / "fpt_1m_rsi_dip.jsonl"

SYMBOL = "FPT"
SOURCE_CASE = "long-vnd-14"
SLICE_START = 45
SLICE_END = 110
PRICE_MIN = 44_000
PRICE_MAX = 46_000
INTRA_BAR_SPREAD = 50
TICK_VOLUME = 100
RSI_PERIOD = 14
RSI_THRESHOLD = 30.0
VN_TZ = datetime.timezone(datetime.timedelta(hours=7))
SESSION_START = datetime.datetime(2030, 5, 6, 9, 15, 0, tzinfo=VN_TZ)
MINUTE_MS = 60_000
TICK_OFFSETS_MS = (5_000, 30_000, 55_000)


def load_rescaled_closes() -> list[int]:
    """Load the source close slice from rsi.json and rescale to [PRICE_MIN, PRICE_MAX]."""
    payload = json.loads(RSI_FIXTURE_PATH.read_text(encoding="utf-8"))
    case = next(c for c in payload["cases"] if c["name"] == SOURCE_CASE)
    raw: list[float] = case["input"]["close"][SLICE_START:SLICE_END]
    lo, hi = min(raw), max(raw)
    span = hi - lo
    return [round(PRICE_MIN + (x - lo) / span * (PRICE_MAX - PRICE_MIN)) for x in raw]


def build_ticks(closes: list[int]) -> list[Tick]:
    """Synthesize 3 ticks per 1-minute bar whose final tick lands on `closes[i]`."""
    start_ms = int(SESSION_START.timestamp() * 1_000)
    ticks: list[Tick] = []
    seq = 1
    for i, close in enumerate(closes):
        bar_start_ms = start_ms + i * MINUTE_MS
        open_px = closes[i - 1] if i > 0 else close
        mid_px = (
            close + INTRA_BAR_SPREAD
            if close + INTRA_BAR_SPREAD <= PRICE_MAX
            else close - INTRA_BAR_SPREAD
        )
        prices = (open_px, mid_px, close)
        sides = (Side.B, Side.S, Side.B)
        for offset_ms, px, side in zip(TICK_OFFSETS_MS, prices, sides, strict=True):
            ticks.append(
                Tick(
                    v=1,
                    src="replay",
                    sym=SYMBOL,
                    ts=bar_start_ms + offset_ms,
                    px=px,
                    vol=TICK_VOLUME,
                    side=side,
                    seq=seq,
                )
            )
            seq += 1
    return ticks


def main() -> None:
    closes = load_rescaled_closes()
    warmup = ref_warmup_bars("rsi", {"n": RSI_PERIOD})
    rsi_values = ref_rsi([float(c) for c in closes], RSI_PERIOD)
    qualifying = [
        (i, round(val, 3))
        for i, val in enumerate(rsi_values)
        if i >= warmup - 1 and val is not None and val < RSI_THRESHOLD
    ]
    if len(qualifying) < 2:
        raise RuntimeError(f"Expected >= 2 qualifying bars after warmup, got {qualifying}")

    ticks = build_ticks(closes)
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    lines = [tick.model_dump_json() for tick in ticks]
    OUTPUT_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(
        f"Wrote {len(ticks)} ticks ({len(closes)} bars) to {OUTPUT_PATH}; "
        f"warmup={warmup}, qualifying_bars={len(qualifying)} "
        f"(first={qualifying[0]}, last={qualifying[-1]})"
    )


if __name__ == "__main__":
    main()
