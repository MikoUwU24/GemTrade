# Alpaca Market Data v2 Fixtures

## REST fixtures

- `bars_15min_sip.json`: Two-page paginated `/v2/stocks/bars?timeframe=15Min&feed=sip` payload derived from `docs/superpowers/notes/s15-spike-raw/alpaca_probe.json` (plus synthetic page 2 for pagination coverage).
- `bars_1min_iex.json`: Two-page paginated `/v2/stocks/bars?timeframe=1Min&feed=iex` payload derived from `docs/superpowers/notes/s15-spike-raw/alpaca_probe.json`.

## WebSocket stream fixtures (unverified live)

Status: **unverified live** — constructed from Alpaca Market Data v2 WebSocket documentation (`wss://stream.data.alpaca.markets/v2/iex`). Live verification against a real US trading session happens in Task 21.

- `stream_bars_trades.jsonl`: Connected/authenticated handshake, subscription ack, 5 `AAPL` trades within 1 s, 1 `BRK.B` trade, and 1-minute `b` bars for `AAPL` and `BRK.B` (using `Decimal` `ROUND_HALF_UP` test prices such as `341.045`, `562.835`, `561.905`).
- `stream_auth_401.jsonl`: Authentication failure frame (`code: 401`).
- `stream_error_406.jsonl`: Connection limit exceeded frame (`code: 406`).
