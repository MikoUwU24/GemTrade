import httpx

from gemtrade_data.adapters.dnse_client import DnseClient, DnseClientConfig
from gemtrade_data.realtime.dnse_trades import DnseTradeHistory

NOON_VN_MS = 1_795_410_000_000  # 2026-11-23 12:00:00 ICT
VN_MIDNIGHT_S = 1_795_366_800  # 2026-11-23 00:00:00 ICT


def _history(handler: httpx.MockTransport, max_pages: int = 50) -> DnseTradeHistory:
    config = DnseClientConfig(base_url="https://dnse.test", api_key="k", api_secret="s")
    return DnseTradeHistory(DnseClient(config, transport=handler), max_pages=max_pages)


def test_follows_next_page_token_and_sends_window_in_seconds() -> None:
    seen: list[httpx.Request] = []
    pages = {
        None: {"trades": [{"symbol": "FPT", "totalVolumeTraded": 1}], "nextPageToken": "abc"},
        "abc": {"trades": [{"symbol": "FPT", "totalVolumeTraded": 2}], "nextPageToken": None},
    }

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=pages[request.url.params.get("nextPageToken")])

    history = _history(httpx.MockTransport(handler))
    rows = history.trades("FPT", NOON_VN_MS - 5_500, NOON_VN_MS + 1)
    assert [row["totalVolumeTraded"] for row in rows] == [1, 2]
    assert seen[0].url.path == "/price/FPT/trades"
    params = seen[0].url.params
    assert params["from"] == str((NOON_VN_MS - 5_500) // 1000)
    assert params["to"] == str(NOON_VN_MS // 1000 + 1)
    assert (params["boardId"], params["order"], params["limit"]) == ("G1", "asc", "1000")
    assert history.requests == 2


def test_window_never_reaches_into_the_previous_day() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"trades": []})

    _history(httpx.MockTransport(handler)).trades("FPT", 0, NOON_VN_MS)
    assert seen[0].url.params["from"] == str(VN_MIDNIGHT_S)


def test_stops_after_max_pages() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"trades": [{"symbol": "FPT"}], "nextPageToken": "again"})

    history = _history(httpx.MockTransport(handler), max_pages=3)
    assert len(history.trades("FPT", NOON_VN_MS, NOON_VN_MS)) == 3
    assert history.requests == 3
