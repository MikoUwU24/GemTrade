"""S15 spike: Alpaca market data with the paper key (IEX feed). Never prints the key."""
import json, sys
from pathlib import Path
import httpx

env = {}
for line in Path(sys.argv[1]).read_text(encoding="utf-8").splitlines():
    if line.startswith("ALPACA_API_"):
        k, _, v = line.partition("=")
        env[k] = v.strip()
H = {"APCA-API-KEY-ID": env["ALPACA_API_KEY"], "APCA-API-SECRET-KEY": env["ALPACA_API_SECRET"]}
D = "https://data.alpaca.markets/v2"
out = {}
r = httpx.get(f"{D}/stocks/bars", params={"symbols": "AAPL,BRK.B", "timeframe": "1Min", "feed": "iex",
              "start": "2026-12-11T14:30:00Z", "end": "2026-12-11T21:00:00Z", "limit": 10000}, headers=H, timeout=20)
out["bars_1m_iex"] = {"status": r.status_code}
if r.status_code == 200:
    b = r.json()["bars"]
    out["bars_1m_iex"].update({s: {"count": len(v), "first": v[0], "volume_sum": sum(x["v"] for x in v)} for s, v in b.items()})
else:
    out["bars_1m_iex"]["body"] = r.text[:200]
r = httpx.get(f"{D}/stocks/bars", params={"symbols": "AAPL", "timeframe": "1Day", "feed": "sip",
              "start": "2026-12-11T00:00:00Z", "end": "2026-12-12T00:00:00Z"}, headers=H, timeout=20)
out["bars_1d_sip_yesterday"] = {"status": r.status_code, "body": r.json() if r.status_code == 200 else r.text[:200]}
r = httpx.get(f"{D}/stocks/snapshots", params={"symbols": "AAPL", "feed": "iex"}, headers=H, timeout=20)
out["snapshot_iex"] = {"status": r.status_code, "keys": list((r.json().get("AAPL") or {}).keys()) if r.status_code == 200 else r.text[:200]}
json.dump(out, sys.stdout, indent=1, default=str)
