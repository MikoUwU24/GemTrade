# P2 spike: DNSE LightSpeed market data stream

Spike for P2c Task 1 (P2.0). Decides how Task 5 (DNSE stream adapter), the standby source and Task 8 (CW/futures catalog) get built.

**Status (2026-11-24 09:35 ICT): partial.** The stream protocol, auth, subscribe rules and limits are verified live. No market data arrived on 2026-11-24: the market did not trade that morning (see "Live session 2026-11-24"). Every per-tick answer below comes from the full trade history of the previous session (2026-11-23), pulled from DNSE REST, which carries the same fields as the stream `tick_extra` channel. Items that only a live stream can answer are marked **pending live**.

Sources:
- https://developers.dnse.com.vn/docs/guide/market-data/connect/ (Market Data WebSocket)
- https://developers.dnse.com.vn/docs/guide/enum/market_data/ (enums: boardId, eventId, tradingSessionId, ...)
- https://developers.dnse.com.vn/docs/guide/ratelimits/
- https://github.com/dnse-tech/openapi-sdk (`python/dnse/websocket/*.py`, `python/websocket-marketdata/*.py`, `spec/dnse-openapi-2026-09-15.yaml`)

Raw captures (gitignored, `data/.bronze/spike/`): `dnse-2026-11-24.jsonl` (stream recorder, one line per message with local `recv_ms`) and `dnse-rest-2026-11-23.jsonl` (REST trade and index history, 2026-11-23, 164,440 rows). Account identifiers (`user_id` in `auth_success`) are redacted in both files and in this note.

## Protocol

- URL `wss://ws-openapi.dnse.com.vn/v1/stream?encoding=msgpack|json`. Sandbox `wss://ws-sb-openapi.dnse.com.vn`. Text frames for `json`, binary MessagePack frames for `msgpack`. Same key/secret as REST; no JWT, trading password or OTP needed for market data.
- Handshake: server sends `welcome`, client must authenticate within 30 s.
  ```json
  {"action": "welcome", "session_id": "conn_1795486163473251914", "timestamp": 1795486163, "message": "Please authenticate within 30 seconds"}
  ```
- **Auth is not the REST signature.** Client sends `{"action":"auth","api_key":<key>,"signature":<sig>,"timestamp":<epoch s>,"nonce":<str>}` with `sig = hex(HMAC-SHA256(secret, f"{api_key}:{timestamp}:{nonce}"))` (lowercase hex, no Base64, no percent-encoding). The SDK uses epoch microseconds as nonce. Reply:
  ```json
  {"action": "auth_success", "user_id": "<REDACTED>", "capabilities": {"batch_delivery": false}, "rate_limit": {"messages_per_second": 100, "subscriptions_max": 100}}
  ```
  `user_id` is a Base64 blob derived from the key: never log it.
- Subscribe: `{"action":"subscribe","channels":[{"name":"tick_extra.G1.msgpack","symbols":["FPT","HPG"]}, ...]}`; several channels per message are fine. Unsubscribe has the same shape with `"action":"unsubscribe"`. Ack per channel:
  ```json
  {"action": "subscribed", "channel": "tick.G1.msgpack", "symbols": ["FPT", "HPG", "SSI"], "status": "active"}
  ```
  The ack always names the channel `.msgpack`, even on a `json` connection asking for `tick.G1.json` (seen 2026-11-24). Whether a json connection then receives data is **pending live**; use `msgpack` (SDK default) to be safe.
- **The server validates nothing on subscribe.** `tick.G1.msgpack` with symbol `NOTASYMBOL`, `market_index.FOO.msgpack` and an invented `bogus.G1.msgpack` all came back `"status": "active"`. The adapter must validate symbols against `instruments` itself and treat "subscribed but silent" as a possible typo.
- Keepalive: server sends `{"action":"ping","timestamp":<ms>}` right after auth (and, per docs, every 3 min); client answers `{"action":"pong"}` within 1 min or is dropped. Client may send `{"action":"ping"}` at any time and gets `{"action":"pong","timestamp":<s>}`. With a client ping every 25 s the server sent no further pings in 25 min. Result of the "never answer pings" test: see "Disconnect behaviour".
- Limits (docs + observed): max **10 connections per user**, max **8 h per connection** (server closes), max **200 streams per connection** where a stream is one (channel, symbol) pair. Observed: 10 channels × 20 symbols = 200 accepted, the 11th channel failed with
  ```json
  {"action": "error", "code": "SUBSCRIBE_FAILED", "message": "MAX_CHANNELS_EXCEEDED: max 200 channels for tier normalUser"}
  ```
  Wildcards are refused for this account tier (`session.STO.*.msgpack`):
  ```json
  {"action": "error", "code": "SUBSCRIBE_FAILED", "message": "WILDCARD_NOT_ALLOWED: wildcard subscriptions are not permitted for tier normalUser"}
  ```
  So one channel for the whole market (~1,550 stocks/ETF + 477 CW + futures) needs ~10 connections, the per-user maximum. Two channels per symbol (trades + book) cannot cover the whole market on one key.
- No snapshot on subscribe: after subscribing at 09:09 no `security_definition`, `top_price` or `market_index` message arrived. Startup state (ref/ceil/floor, current book, last price) must come from REST.

### Channels

| Channel | Symbols | Use for GemTrade |
|---|---|---|
| `tick.{board}` | stock/CW code, futures **KRX code** (`41I1GC000`) | trades without side |
| `tick_extra.{board}` | same | trades with `side` (`BUY`/`SELL`/`UNSPECIFIED`) and `avgPrice` → `Tick` |
| `top_price.{board}` | same | `Book` (HOSE 3 levels, HNX/UPCOM 10) |
| `security_definition.{board}` | same | ref/ceil/floor, status; pushed ~08:00 (BOD) and ~20:00 (EOD) |
| `expected_price.{board}` | same | ATO/ATC indicative price and volume |
| `ohlc.{res}`, `ohlc_closed.{res}` | stock code; futures **`symbolType`** (`VN30F1M`); index name | live/closed candles |
| `market_index.{name}` | none (name in channel) | `IndexTick`, every 5 s |
| `estimated_market_index.VN30` | none | estimated VN30 |
| `session.{tscProdGrpId}.{board}` | none; groups `STO`, `STX`, `UPX`, `FIO` (index futures), `FBX`, `HCX` | `SessionEvent` |
| `foreign.{board}`, `market_index_influence.{name}.{days}` | | not needed in P2 |

Boards: `G1` round lot, `G3` post-close (PLO), `G4` odd lot, `T1/T3/T4/T6` put-through. GemTrade needs `G1` only.

## Live session 2026-11-24

Recorder: `tick.G1`, `tick_extra.G1`, `top_price.G1`, `security_definition.G1`, `expected_price.G1`, `ohlc.1`, `ohlc_closed.1` for 20 symbols (FPT VNM HPG VCB MWG TCB SSI ACB VIC MSN; HNX SHS PVS; UPCoM ACV; CW CVPB2630 CHPG2634; futures VN30F1M, 41I1GC000, 41I1H1000; VNINDEX VN30), `market_index` for VNINDEX VN30 HNX HNX30 UPCOM, `session.{STO,STX,UPX,DVX,FIO,HCX}.G1`. Connected 09:09:38, still connected at 09:35.

Result up to 09:35: **zero market data messages**, only acks, pings and pongs. Cross-checks at the same time:
- DNSE REST `GET /market/trading-session?boardId=G1&tscProdGrpId=STO` still returned the previous close: `{"marketId":"STO","boardId":"G1","tscProdGrpId":"STO","tradingSessionId":"99","eventId":"AC2","time":"2026-11-23 14:45:00.050"}`; same for `FIO` (futures open at 08:45 on a normal day).
- `GET /price/41I1GC000/trades/latest` and `/price/FPT/quotes/latest` returned 2026-11-23 14:45 data; `/price/ohlc?resolution=1` for FPT today returned empty arrays.
- `GET /price/FPT/secdef` still carried the 20:11 EOD batch of 2026-11-23 (no 08:00 BOD batch).
- `GET /market/working-dates` returns `["2026-11-25","2026-11-26",...]`, without 2026-11-24.
- VNDirect's public chart API also had no 2026-11-24 bars for FPT.

So the market did not trade (or exchange data did not flow) on the morning of 2026-11-24. This is not a stream or credential fault. The recorder keeps running until 14:50 in case trading starts late.

## Session answers (from 2026-11-23 REST history)

The REST trade history (`GET /price/{symbol}/trades?boardId=G1&from&to&limit≤1000&order=asc&nextPageToken`) returns every trade of the day with the same fields as `tick_extra`. For all 16 instruments pulled, `sum(matchQtty)` equals the last `totalVolumeTraded`, so the history is complete.

Sample (FPT, first ATO print):
```json
{"marketId": "STO", "boardId": "G1", "isin": "VN000000FPT1", "symbol": "FPT", "matchPrice": 44.9, "matchQtty": 20, "side": "SELL", "avgPrice": 44.9, "totalVolumeTraded": 20, "grossTradeAmount": 0.00898, "highestPrice": 44.9, "lowestPrice": 44.9, "openPrice": 44.9, "time": "2026-11-23 09:15:01.500"}
```
The stream payload differs only in `time` (`{"Seconds": ..., "Nanos": ...}` instead of a GMT+7 string) and adds `tradingSessionId` (docs; **pending live**).

### Ticks per second

16 instruments (13 stocks, 2 CW, VN30F1M), 2026-11-23:

| | trades | avg/s over continuous session (3 h 45 min) | peak 1 s |
|---|---|---|---|
| all 16 | 199,134 | 14.8 | 1,482 (14:45:00, ATC prints) |
| stocks + CW | 69,010 | 5.1 | 874 (14:45:04), 634 (09:15:01, ATO) |
| VN30F1M (`41I1GC000`) | 130,124 | 9.6 | 1,317 (14:45:00) |

Busiest continuous minute: 10:25, 2,558 trades (~43/s). Per symbol, avg/s over the day: FPT 1.09 (peak 328), SSI 0.45, HPG 0.33, VCB 0.30, TCB 0.30, VNM 0.17, VIC 0.16, MSN 0.15, MWG 0.13, ACB 0.13, SHS 0.12, PVS 0.08, ACV 0.05, CVPB2630 0.01, CHPG2634 <0.01. The futures contract alone outnumbers all 15 other symbols. The server's `messages_per_second: 100` from `auth_success` is assumed to be a client-side limit; whether the server batches or drops above it during the ATC burst is **pending live**.

### Futures, CW and index coverage

- **Futures: yes.** `41I1GC000` (VN30F1M, December 2026) trades from 09:00:00.049 to 14:45:00.575. Stream trade channels take the KRX code; `ohlc` channels and REST `/price/ohlc?type=DERIVATIVE` take `VN30F1M` (KRX code returns empty arrays there).
  ```json
  {"marketId": "DVX", "boardId": "G1", "isin": "VN41I1GC0000", "symbol": "41I1GC000", "matchPrice": 1775, "matchQtty": 1, "side": "SELL", "avgPrice": 1775, "totalVolumeTraded": 1, "grossTradeAmount": 0.1775, "highestPrice": 1775, "lowestPrice": 1775, "openPrice": 1775, "time": "2026-11-23 09:00:00.049"}
  ```
- **CW: yes**, same shape as stocks, thin (153 and 36 trades/day):
  ```json
  {"marketId": "STO", "boardId": "G1", "isin": "VN0CVPB26302", "symbol": "CVPB2630", "matchPrice": 0.29, "matchQtty": 500, "side": "BUY", "avgPrice": 0.29, "totalVolumeTraded": 500, "grossTradeAmount": 0.00145, "highestPrice": 0.29, "lowestPrice": 0.29, "openPrice": 0.29, "time": "2026-11-23 09:17:01.498"}
  ```
- **Indices: yes**, as `market_index` snapshots every 5 s (HOSE indices) or 10 s (HNX, UPCOM), not as trades. Fields include `valueIndexes`, `priorValueIndexes` (reference), `changedValue`, breadth counts, `totalVolumeTraded`, `tradingSessionId`. REST history sample:
  ```json
  {"marketId": "STO", "indexName": "VN30", "tradingSessionId": "40", "marketIndexClass": "HSX", "indexTypeCode": "101", "currencyCode": "VND", "transactionTime": "2026-11-23 14:01:50.047", "valueIndexes": 1791.66, "totalVolumeTraded": 167861933, "grossTradeAmount": 4580.9154856, "highestValueIndexes": 1795.19, "lowestValueIndexes": 1762.47, "changedValue": 4.820000000000164, "changedRatio": 0.27, "priorValueIndexes": 1786.84, "...": "breadth fields omitted"}
  ```
  `changedValue` is a raw float (`4.820000000000164`): round to `price_scale` 2, never compare floats.

### Top 3 price steps (absolute change between consecutive trades, count)

| Symbol | 1st | 2nd | 3rd |
|---|---|---|---|
| FPT (~46k) | 0.05 (3,279) | 0.10 (120) | 0.15 (15) |
| HPG, TCB, SSI, ACB (<50k) | 0.05 | 0.10 | 0.15 |
| VNM, MWG, VIC, MSN (≥50k) | 0.1 | 0.2 | 0.3 / 0.4 |
| VCB (~50k boundary) | 0.1 (494) | 0.05 (476) | 0.2 |
| SHS, PVS (HNX), ACV (UPCoM) | 0.1 | 0.2 | 0.3 |
| CVPB2630, CHPG2634 (CW) | 0.01 | 0.02 | 0.03 |
| 41I1GC000 (futures) | 0.1 (26,872) | 0.2 (8,466) | 0.3 (3,928) |

Matches the exchange tick sizes: HOSE 10/50/100 VND by price band, HNX/UPCoM 100 VND, CW 10 VND, VN30F 0.1 point.

### Ceiling / floor / reference

From `security_definition` (stream, BOD ~08:00 and EOD ~20:00) or `GET /price/{symbol}/secdef?boardId=G1` (returns a JSON **array**; the shared `DnseClient.get` rejects lists, so Task 5 needs a list-returning call). The 20:11 EOD batch already holds the next session's values:
```json
[{"marketId":"STO","boardId":"G1","isin":"VN000000FPT1","symbol":"FPT","productGrpId":"STO","securityGroupId":"ST","basicPrice":46.85,"ceilingPrice":50.1,"floorPrice":43.6,"openInterestQuantity":null,"securityStatus":"UNSPECIFIED","symbolAdminStatusCode":"NRM","symbolTradingMethodStatusCode":"NRM","symbolTradingSanctionStatusCode":"NRM","finalTradeDate":null,"listingDate":"2006-12-13T00:00:00Z","time":"2026-11-23 20:11:24.403"}]
[{"marketId":"STO","boardId":"G1","isin":"VN0CVPB26302","symbol":"CVPB2630","productGrpId":"STO","securityGroupId":"EW","basicPrice":0.34,"ceilingPrice":0.92,"floorPrice":0.01,"openInterestQuantity":null,"securityStatus":"UNSPECIFIED","symbolAdminStatusCode":"NRM","symbolTradingMethodStatusCode":"NRM","symbolTradingSanctionStatusCode":"NRM","finalTradeDate":null,"listingDate":"2026-10-22T00:00:00Z","time":"2026-11-23 20:11:24.577"}]
[{"marketId":"DVX","boardId":"G1","isin":"VN41I1GC0000","symbol":"41I1GC000","productGrpId":"FIO","securityGroupId":"FU","basicPrice":1789.3,"ceilingPrice":1914.5,"floorPrice":1664.1,"openInterestQuantity":32817,"securityStatus":"UNSPECIFIED","symbolAdminStatusCode":"NRM","symbolTradingMethodStatusCode":"NRM","symbolTradingSanctionStatusCode":"NRM","finalTradeDate":null,"listingDate":"2026-04-17T00:00:00Z","time":"2026-11-23 20:10:24.342"}]
```
FPT and VN30F1M follow the flat 7% band. **The CW band is not 7% of the CW price**: CVPB2630 ref 0.34 has ceiling 0.92 and floor 0.01, because a CW band follows the underlying's band. The flat "CW 7%" in the P2c constraints gives wrong ceil/floor for every CW; Task 5 should take ref/ceil/floor from `security_definition` instead. `VN30F1M` itself is not a valid secdef symbol (empty array); use the KRX code.

### Session events (ATO / continuous / lunch / ATC / close)

Stream `session` channel: **pending live**. What the 2026-11-23 data shows:
- Enum (docs): `tradingSessionId` 10 ATO, 40 continuous, 30 ATC, 80 PCA for halted symbols, 99 closed. `eventId` AA1 ATO start, AB1 continuous start, BC1 ATC start, AC2 ATC match, AW8 lunch break, AW9 resume, AB2 board end.
- REST `GET /market/trading-session` returns only the latest event per group: STO `AC2` at 14:45:00.050, FIO `AC2` at 14:45:00.411, STX `AB2` at 15:00:01.020. `tscProdGrpId=DVX` is rejected (`invalid tscProdGrpId`); futures use `FIO`.
- VN30 index `tradingSessionId` on 2026-11-23: `10` 09:00:00–09:14:55, `40` 09:15:00–14:29:55, `30` 14:30:00–14:45:00, `99` 14:45:05–15:05. **The index stays `40` through lunch and keeps publishing every 5 s 11:30–13:00**, so lunch is visible only through `session` `AW8`/`AW9` or the clock. HNX: `40`, `30`, `99` (no ATO). UPCOM: `40`, `99` (no ATO, no ATC).
- ATO and ATC results are **not a single print**. HOSE ATO for FPT is 328 trades at 44.9 stamped 09:15:01.500–09:15:01.6xx; ATC is ~315 trades at 46.85 stamped 14:45:00–14:45:05, each with its own `side` and `matchQtty`. The official open/close is `openPrice` on any later trade and the last ATC price. HNX and UPCoM have no ATO: first trades at 09:00:01. UPCoM trades continue until 15:00 (ACV last trade 14:59:21). Futures: first trade 09:00:00.049 (ATO 08:45–09:00 crosses at 09:00), ATC at 14:45:00.

### `seq`

No payload carries a sequence number (docs, SDK models, REST rows). The REST `nextPageToken` is Base64 of `<internal id>_<ISO time>` (`99050898_2026-11-23T07:01:46.787Z`), so DNSE has a trade id but does not expose it per row. Use `totalVolumeTraded` (cumulative per symbol per day) instead:
- gap check: `new.totalVolumeTraded == last.totalVolumeTraded + new.matchQtty`;
- dedupe key: `(symbol, totalVolumeTraded)` is unique per trade and also works across a failover.
Several trades share one millisecond (FPT 21 in the same ms at 13:46:53.935; futures 29 at 09:00:00.119), and in REST order `totalVolumeTraded` goes backwards inside such a tie (FPT 5 times, futures 42 times): sort by `(time, totalVolumeTraded)`. The architecture dedupe key `(sym, ts, px, vol)` would wrongly merge genuine identical trades in the same millisecond (`FPT 14:45:02.489`: 20 prints, many with equal price and qty). Map `seq = totalVolumeTraded` in the adapter.

### Price and volume units

- Price: stocks, ETF and CW in **thousand VND** (`matchPrice 46.85` = 46,850 VND); futures and indices in **points**. Same as REST OHLC, so `PRICE_UNIT` in `adapters/dnse_source.py` applies unchanged.
- **Volume: stock and CW quantities in trades are in units of 10 shares.** `matchQtty`/`totalVolumeTraded` FPT 1,698,540 vs REST daily OHLC `v` 16,985,400 (and VNDirect `nmVolume` 1.69854E7). Same factor 10 for HPG, SHS (HNX), PVS, ACV (UPCoM), CVPB2630 and CHPG2634. Futures are in contracts (254,042 = daily `v` 254,042). Index `totalVolumeTraded` looks like shares (VN30 251,375,978 at close vs daily OHLC `v` 241,737,680; the two differ, probably put-through, not checked). Task 5 needs a `VOLUME_UNIT` per kind (stock/etf/cw 10, future 1) next to `PRICE_UNIT`; to recheck on the stream (**pending live**).
- `grossTradeAmount` is in billion VND (FPT 778.255745 = 778 billion).

### Source `ts` vs receive time

**Pending live.** Stream `time` is `{"Seconds": <epoch s>, "Nanos": <ns>}` (exchange time); REST uses `"YYYY-MM-DD HH:MM:SS.mmm"` in GMT+7. The recorder stores local `recv_ms` on every line so the lag can be computed once data flows. REST calls answered in 10–60 ms from Hanoi.

### Disconnect behaviour

Documented: server closes after 8 h; drops a client that does not answer a ping within 1 min; the SDK reconnects with backoff 1, 2, 4 … 60 s, re-authenticates and re-subscribes every channel. Observed: no snapshot and no replay on (re)subscribe, so every reconnect leaves a gap. Gap fill: REST `/price/{symbol}/trades?from=<last ts>` (asc, paged) and dedupe by `(symbol, totalVolumeTraded)`; book from `/price/{symbol}/quotes/latest`; ref/ceil/floor from `/price/{symbol}/secdef`.

No-pong test (connect 09:18:41, never answer the server's ping, send nothing, websocket-level pings off): the server sent only the one `ping` right after auth, sent no further ping, and **did not close the connection for 15 min** (killed by our 900 s timeout at 09:33:41). The 3-min ping / 1-min pong rule was not enforced on an idle, data-less morning, so silence on the socket is not a liveness signal: the adapter must detect a dead feed itself (client ping/pong round-trip, plus the 30 s no-tick rule during the session).

Behaviour under a real mid-session disconnect (data loss, reconnect time): **pending live**.

## REST for standby and catalog (Step 4)

- **`/price/ohlc?resolution=1`** works: FPT 2026-11-23 has 226 one-minute bars, first 09:15, last 14:45 (only minutes with trades). In-session freshness (how many seconds behind the last trade) is **pending live**: on 2026-11-24 the endpoint returned empty arrays because nothing traded.
- **Better standby source: `/price/{symbol}/trades`** (full trade history, ms time, `side`, cumulative volume, `order=asc`, `limit` ≤ 1000, `nextPageToken`) and `/price/{symbol}/trades/latest`:
  ```json
  {"trades": [{"marketId": "STO", "boardId": "G1", "isin": "VN000000FPT1", "symbol": "FPT", "matchPrice": 46.85, "matchQtty": 20, "side": "BUY", "avgPrice": 45.819, "totalVolumeTraded": 1698540, "grossTradeAmount": 778.255745, "highestPrice": 47.15, "lowestPrice": 44.05, "openPrice": 44.9, "time": "2026-11-23 14:45:02.494"}]}
  ```
  Polling `from=<last seen>` gives real ticks, not snapshots, so `Tick` keeps per-trade volume and `side`. Also `/price/{symbol}/quotes/latest` for the book.
- **Rate limits decide the poll interval.** Per key and endpoint: trades and latest trades/quotes 10,000/h and 100,000/day; secdef, instruments, trading-session, market-index 1,000/h. Responses carry `X-RateLimit-Limit`, `X-RateLimit-Remaining` (daily) and `X-RateLimit-Reset`. Polling N symbols every P s costs `3600·N/P` per hour: 20 symbols every 5 s = 14,400/h (over), every 10 s = 7,200/h; a full 4.5 h session at 20 symbols / 10 s = 32,400/day. So `rest_poll` covers a watchlist (≤ ~25 symbols at 10 s), not the whole market; §5.7.1's "poll every 5 s" holds only up to ~13 symbols.
- **CW catalog: no.** `/market/instruments?securityGroupId=EW` (477 rows on HOSE) has only `symbol`, `marketId`, `securityGroupId`, empty `symbolType`, `listedDate`, `shortName`, `name`, `indexName`. No strike, conversion ratio, underlying field or maturity. Secdef adds ref/ceil/floor and `listingDate`, but `finalTradeDate` is `null` for CW over REST. The underlying is only in the name, in inconsistent formats: `Chứng quyền VPB/ACBS/7M/127`, `Chứng quyền.ACB.VND.M.CA.T.2025.3`.
  ```json
  {"symbol": "CVPB2630", "marketId": "STO", "securityGroupId": "EW", "symbolType": "", "listedDate": "2026-10-22", "shortName": "Chứng quyền VPB/ACBS/7M/127", "name": "Chứng quyền VPB/ACBS/7M/127", "indexName": null}
  ```
- **Futures list: yes**, via `/market/instruments?securityGroupId=FU` (not `type=DERIVATIVE`, which is an `/price/ohlc` parameter). 8 rows: `41I1GC000` VN30F1M, `41I1H1000` VN30F2M, `41I1H3000` VN30F1Q, `41I1H6000` VN30F2Q, and `41I2GC000`/`41I2H1000`/`41I2H3000`/`41I2H6000` for the VN100 futures (V100F1M ...). `symbolType` maps rolling code to KRX code; `listedDate` is empty; secdef gives `listingDate`, `openInterestQuantity`, but `finalTradeDate` is `null` over REST. KRX code: `41I1` + year letter (G = 2026, H = 2027) + month (1–9, A–C) + `000`.
  ```json
  {"symbol": "41I1GC000", "marketId": "DVX", "securityGroupId": "FU", "symbolType": "VN30F1M", "listedDate": "", "shortName": "HĐTL chỉ số VN30 1 tháng", "name": "HĐTL chỉ số VN30 1 tháng", "indexName": null}
  ```
- **VN30 constituents: yes**, `/market/instruments?indexName=VN30` returns 30 rows with `indexName: ["VN100","VN30"]` (ACB BID BSR CTG FPT GAS GVR HDB HPG LPB MBB MCH MSN MWG SAB SHB SSB SSI STB TCB TCX VCB VHM VIB VIC VJC VNM VPB VPL VRE). `indexName=HNX30` works too.
- Other useful REST: `/price/{index}/market-index?from&to` (same-day window only; `from and to must be in the same date`), `/price/{symbol}/expected-price?from&to`, `/market/working-dates` (future trading days).

## Live session 2026-11-30

Full-day run on `main` (`1173f60`), ingestor `--primary dnse --standby rest_poll`, 444 symbols on 3 connections, 08:47 → after the close. Evidence (logs, board probe JSON, replay parquet) stays in the gitignored live-day folder `docs/superpowers/plans/2026-11-30-live-day/`.

- **Units confirmed:** stock `px` in VND (FPT 44,750 at 10:03), futures × 10 (`41I1GC000` 17,514 = 1,751.4), indices × 100 (VNINDEX 165,137). `seq × VOLUME_UNIT 10` = sum of 1m volume for HOSE stocks (357,791,500 vs 357,770,200, 0.006% short) and ETFs (exact); futures `seq × 1` 0.11% short (244,465 vs 244,196 on `41I1GC000`).
- **Against the DNSE daily REST bars** (391 HOSE stock+ETF symbols): volume 0.0058% short, 0 symbols missing, 0 high/low and 0 close mismatches. This checks the stream against DNSE's own REST, not against an independent public board.
- **Side:** `B` and `S` in continuous trading; indices always `U`. `seq_backwards = 0` for every group.
- **Lag `time` → XADD** (5 min at 10:03, 7,305 ticks): p50 15 ms, p95 60 ms, p99 128 ms; indices p50 66 ms, p95 312 ms.
- **Session events** (`sys:session`): HOSE ATO 09:00:01, CONT 09:15:03, BREAK 11:30:00, CONT 13:00:00, ATC 14:30:01, CLOSED 14:45:01. HNX and derivatives CONT 09:00, BREAK 11:30, CONT 13:00, ATC 14:30, CLOSED 14:45. UPCoM CONT 09:00:02 → CLOSED 15:00:01 with no ATC. **HNX goes CLOSED 14:45 → CONT 14:55 → CLOSED 15:00**: the post-close (PLO) session is mapped to `CONT`.
- **No disconnect and no source switch during the session.** The ingestor skipped 251 ticks as `bad_cumulative_volume` and 6 session events over the day. The `rest_poll` standby hit the shared DNSE trades budget at 09:58, 10:59 and 13:59 (no failover was needed).
- **After the close:** a network loss at 18:07 (DNS failures), then at 18:53 the stream rejected auth (`AUTH_FAILED: timestamp outside valid window (±5 minutes)`) and the `dnse` source stayed crashed until the stop. A clock-skew auth failure is fatal today; it should retry once the clock settles or exit so the container restarts.
- **Price board:** `/board?group=HOSE`, 434 rows, 20 tabs: 60 FPS steady and scrolling at minutes 3, 14 and 28, p95 frame 16.7–16.8 ms, 0 long frames, 0 socket closes.
- **Still open:** comparison against a public board (ref/ceil/floor, cumulative volume), `expected_price` during ATC, whether the server batches above 100 messages/s at ATC, source → browser latency on live data, a real mid-session disconnect, `rest_poll` freshness.

## Live session 2026-12-03

Full-day run of the pre-S7 stack (`.worktrees/main-live`), ingestor `--primary dnse --standby rest_poll`, 08:40 to after the close. Local evidence stays in `docs/superpowers/plans/2026-11-30-live-day/` (gitignored).

- **Against the DNSE daily REST bars** (376 HOSE stock+ETF symbols): volume 0.0014% short (418,436,100 / 418,441,800), 0 symbols missing, 0 high/low and 0 close mismatches. Worst: KSB 0.52%, CII and DXS 0.03%. Futures `seq` vs 1m volume: 0.104% short (the 0.1% limit of the script covers HOSE only). This is DNSE against DNSE, not a public board.
- **Two interruptions.** Laptop asleep 09:49:51 to 10:06:10 (ingestor restarted 10:06:46). Docker Desktop shut down at 13:32:57 for an unknown reason; Postgres and Valkey have no restart policy, so the realtime containers crash-looped until both were started by hand (data path back at 13:36:52).
- **Backfill covers trades, not indices:** stocks and futures have every minute of both gaps. No index bars for 09:50 to 10:05, none for 13:32 to 13:35, and 2 of 4 at 13:36.
- **Sleep recovery:** after the lunch-break sleep (11:30 to 12:30) the `dnse` source reconnected by itself. The processor restarted once (10:12) and the archiver once (12:31), both `TimeoutError`.
- **Valkey runs without AOF.** After the Docker stop the archiver re-read part of the stream: two bronze files start at the same id (13:27). Bronze has 427,198 rows, `md build-replay` wrote 418,531.
- **Index volume:** 1m sums are below the daily bar (VNINDEX 5.6%, HNXINDEX 8.0%, VN30 12.3%, UPCOMINDEX 23.7%); the gaps explain part of it, the rest is not analysed.
- **Schedules:** 05:30, 06:00 and 16:00 all fired. `refresh_daily` ended 16:27:43, later than the 16:00 of BR-23.
- **Not captured:** session phases after 13:33 (`livecheck.py` died with Docker); ATC bars are in `ohlcv_1m` (288 symbols at 14:45).
- **Post-check alerts:** VLP (`missing_adjustment`) is a false alarm: the event exists (1,200 to 1,050, the 150 đ dividend) with `ref_date` 2026-11-16, while the post-check looks only at the session before the ex-date; VLP had not traded in between. ABB (`ratio_mismatch`) is open: DNSE announces a 100:12 bonus (expected 14,821) but its adjusted close is 13,260, about 1.25 in total, so a second corporate action may be missing from the feed. No account held ABB.

## Decisions

- **(a) DNSE adapter:** WebSocket `wss://ws-openapi.dnse.com.vn/v1/stream?encoding=msgpack`, auth `hex(HMAC-SHA256(secret, "key:ts:nonce"))`, client ping every ≤ 60 s and pong on every server ping, reconnect before the 8 h cap. Channels on board `G1`: `tick_extra` for `Tick` (side → `B`/`S`/`U`, `seq = totalVolumeTraded`, `vol = matchQtty × VOLUME_UNIT`), futures by KRX code resolved from `/market/instruments?securityGroupId=FU`; `market_index.{VNINDEX,VN30,HNX,UPCOM}` for `IndexTick`; `session.{STO,STX,UPX,FIO}.G1` for `SessionEvent`; `security_definition` (+ REST secdef at startup) for ref/ceil/floor; `top_price` only if `Book` is needed. Budget 200 (channel, symbol) pairs per connection and 10 connections per key, so the adapter shards symbols across connections and subscribes a bounded universe (VN30 + watchlists + held positions), not all ~2,000 codes. After every reconnect, backfill from REST `/price/{symbol}/trades`.
- **(b) Standby = `rest_poll`**, built on `/price/{symbol}/trades?from=<last>&order=asc` (real ticks with side and cumulative volume, dedupe by `(symbol, totalVolumeTraded)`), poll interval `max(5 s, 0.4 s × N symbols)` to stay under 10,000/h. `replay` stays dev/demo only. Provisional until in-session freshness is measured live.
- **(c) `cw_details` = manual CSV.** DNSE gives no strike, ratio or maturity for CW (instruments and REST secdef). Pre-fill the underlying from the symbol (`C` + underlying + `YY` + serial) and the issuer from `shortName` where present; take ref/ceil/floor per day from `security_definition`. Futures (`future_details`) can come from DNSE (`securityGroupId=FU`, `symbolType`, secdef); expiry date comes from the KRX month code (third Thursday rule) until a live `security_definition` shows `finalTradeDate`.
