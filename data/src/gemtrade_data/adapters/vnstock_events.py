from collections.abc import Mapping, Sequence
from datetime import date

from gemtrade_data.adapters.base import SourceUnavailable
from gemtrade_data.adapters.corporate_events import build_observation
from gemtrade_data.jobs.corporate_actions import CorporateSource, Observation


def parse_vnstock_events(rows: Sequence[Mapping[str, object]]) -> tuple[list[Observation], int]:
    observations: list[Observation] = []
    skipped = 0
    for item in rows:
        raw = {str(k): v for k, v in item.items()}
        obs = build_observation(
            source="vnstock",
            symbol=item.get("symbol"),
            title=item.get("event_title"),
            ex_date_raw=item.get("ex_date"),
            record_date_raw=item.get("record_date"),
            payment_date_raw=item.get("payment_date"),
            description=item.get("event_description"),
            raw=raw,
        )
        if obs is None:
            skipped += 1
        else:
            observations.append(obs)
    return (observations, skipped)


class VnstockEvents:
    name: CorporateSource = "vnstock"

    def fetch(self, symbols: Sequence[str], since: date) -> list[Observation]:
        try:
            from vnstock import Reference
        except ImportError as exc:
            raise SourceUnavailable(
                "vnstock is not installed; install gemtrade-data[events]"
            ) from exc

        df = Reference("dnse").equity.corporate_actions()
        if df is None or getattr(df, "empty", True):
            return []
        rows = df.to_dict(orient="records")
        observations, _ = parse_vnstock_events(rows)
        allowed = set(symbols)
        return [
            obs
            for obs in observations
            if (not allowed or obs.symbol in allowed) and obs.ex_date >= since
        ]
