"""S15 spike: multi-symbol spark endpoint and a short burst (30 requests) to see throttling."""
import json, sys, time
import httpx
UA = {"User-Agent": "Mozilla/5.0 (spike; educational project)"}
out = {}
syms = ["SAP.DE","SIE.DE","ALV.DE","BAS.DE","BMW.DE","VOD.L","HSBA.L","BP.L","SHEL.L","AZN.L",
        "MC.PA","OR.PA","AIR.PA","BNP.PA","SAN.PA","7203.T","6758.T","9984.T","8306.T","6861.T"]
for n in (10, 20, 30):
    r = httpx.get("https://query1.finance.yahoo.com/v8/finance/spark",
                  params={"symbols": ",".join((syms*2)[:n]), "range": "1d", "interval": "15m"}, headers=UA, timeout=20)
    body = r.json() if r.status_code == 200 else r.text[:200]
    out[f"spark{n}"] = {"status": r.status_code, "keys": len(body) if isinstance(body, dict) else body,
                        "sample": (list(body.values())[0] if isinstance(body, dict) and body else None) and {k: (v if not isinstance(v, list) else v[-2:]) for k, v in list(body.values())[0].items() if k in ("timestamp","close","symbol","dataGranularity","chartPreviousClose")}}
    time.sleep(1)
codes = []; t0 = time.monotonic()
for i in range(30):
    r = httpx.get("https://query1.finance.yahoo.com/v8/finance/chart/" + syms[i % len(syms)],
                  params={"interval": "15m", "range": "1d"}, headers=UA, timeout=20)
    codes.append(r.status_code)
out["burst30"] = {"codes": codes, "secs": round(time.monotonic() - t0, 1)}
json.dump(out, sys.stdout, indent=1, ensure_ascii=False)
