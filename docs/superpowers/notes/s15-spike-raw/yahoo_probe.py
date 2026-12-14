"""S15 spike: Yahoo chart API shape, events, currency, timing. Few requests only."""
import json, sys, time
from datetime import datetime, timezone
import httpx

UA = {"User-Agent": "Mozilla/5.0 (spike; educational project)"}
BASE = "https://query1.finance.yahoo.com/v8/finance/chart/"

def chart(sym, interval, rng, events=""):
    params = {"interval": interval, "range": rng, "includePrePost": "false"}
    if events:
        params["events"] = events
    t0 = time.monotonic()
    r = httpx.get(BASE + sym, params=params, headers=UA, timeout=20)
    return r, time.monotonic() - t0

out = {}
for sym in ["AAPL", "SAP.DE", "VOD.L", "MC.PA", "7203.T", "NVDA", "BRK-B", "EURUSD=X", "GBPUSD=X", "JPY=X", "^GSPC"]:
    r, dt = chart(sym, "15m", "5d")
    entry = {"status": r.status_code, "secs": round(dt, 2)}
    if r.status_code == 200:
        res = r.json()["chart"]["result"][0]
        m = res["meta"]
        ts = res.get("timestamp") or []
        entry.update({
            "currency": m.get("currency"), "exchangeName": m.get("exchangeName"),
            "fullExchangeName": m.get("fullExchangeName"), "tz": m.get("exchangeTimezoneName"),
            "gmtoffset": m.get("gmtoffset"), "priceHint": m.get("priceHint"),
            "instrumentType": m.get("instrumentType"),
            "regularMarketTime": datetime.fromtimestamp(m.get("regularMarketTime", 0), timezone.utc).isoformat(),
            "lastBar": datetime.fromtimestamp(ts[-1], timezone.utc).isoformat() if ts else None,
            "bars": len(ts),
            "dataGranularity": m.get("dataGranularity"),
            "tradingPeriods_regular_sample": (m.get("currentTradingPeriod") or {}).get("regular"),
            "sampleClose": (res["indicators"]["quote"][0].get("close") or [None])[-1],
        })
    else:
        entry["body"] = r.text[:200]
    out[sym] = entry
    time.sleep(1.0)

# events: splits/dividends over 10y
for sym in ["AAPL", "NVDA", "7203.T", "VOD.L"]:
    r, dt = chart(sym, "1d", "10y", "div,splits")
    e = {"status": r.status_code}
    if r.status_code == 200:
        res = r.json()["chart"]["result"][0]
        ev = res.get("events") or {}
        splits = ev.get("splits") or {}
        divs = ev.get("dividends") or {}
        e["splits"] = [v for v in splits.values()][-3:]
        e["dividends_count"] = len(divs)
        e["dividend_sample"] = list(divs.values())[-1] if divs else None
        q = res["indicators"]
        e["has_adjclose"] = "adjclose" in q
        e["bars"] = len(res.get("timestamp") or [])
    out[f"events:{sym}"] = e
    time.sleep(1.0)

# 1m availability
r, _ = chart("AAPL", "1m", "1d")
out["AAPL 1m"] = {"status": r.status_code, "bars": len(r.json()["chart"]["result"][0].get("timestamp") or []) if r.status_code == 200 else r.text[:120]}
json.dump(out, sys.stdout, indent=1, ensure_ascii=False)
