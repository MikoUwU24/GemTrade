from collections.abc import Mapping, Sequence
from datetime import date

from gemtrade_data.adapters.corporate_events import build_observation
from gemtrade_data.adapters.dnse_client import DnseClient
from gemtrade_data.jobs.corporate_actions import CorporateSource, Observation

CORPORATE_ACTIONS_PATH = "/market/corporate-actions"


def parse_dnse_events(payload: Mapping[str, object]) -> tuple[list[Observation], int]:
    rows = payload.get("corporateActions")
    if not isinstance(rows, list):
        return ([], 0)
    observations: list[Observation] = []
    skipped = 0
    for item in rows:
        if not isinstance(item, Mapping):
            skipped += 1
            continue
        raw = {str(k): v for k, v in item.items()}
        obs = build_observation(
            source="dnse",
            symbol=item.get("symbol"),
            title=item.get("name"),
            ex_date_raw=item.get("exDate"),
            record_date_raw=item.get("recordDate"),
            payment_date_raw=item.get("processDate"),
            description=item.get("description"),
            raw=raw,
        )
        if obs is None:
            skipped += 1
        else:
            observations.append(obs)
    return (observations, skipped)


class DnseEvents:
    name: CorporateSource = "dnse"

    def __init__(self, client: DnseClient) -> None:
        self._client = client

    def fetch(self, symbols: Sequence[str], since: date) -> list[Observation]:
        payload = self._client.get(CORPORATE_ACTIONS_PATH, {})
        observations, _ = parse_dnse_events(payload)
        allowed = set(symbols)
        return [
            obs
            for obs in observations
            if (not allowed or obs.symbol in allowed) and obs.ex_date >= since
        ]
