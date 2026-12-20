# International Markets: XETRA, LSE, Euronext Paris, TSE (merged spec + plan)

**Status:** Built on `feat/s16` (from `main` `f0bae8f`), 2026-12-19; PR against `main` opened 2026-12-20. `F-31` stays 🟡: P9.2 (Europe and Japan) is done in code and tests, P9.3 (per-market competitions, `BR-199`) is not started, and **nothing here has been checked against a live Yahoo session** (see "Chưa kiểm"). Task 1 was implemented by Antigravity, Tasks 2–21 by Claude Code inline (executing-plans). The sprint demo (exchange USD → JPY, buy 100 `7203.T`, a bar that starts before the order never fills) runs on a recorded Tokyo session replay (`apps/web/e2e/international-tse.spec.ts`). Verify names against `packages/contracts/src/markets.ts`, `packages/trading-core/src/{international-market-policy,international-money,international-session,tse-limits}.ts`, `data/src/gemtrade_data/international/` and `apps/web/src/trading/international/` before relying on this doc.

**Source files merged:**
- `docs/superpowers/specs/2026-12-19-s16-international-eu-jp-design.md` (owner rulings E1–E4, design rulings D1–D16, RED proofs RFE1–RFE10, cut order)
- `docs/superpowers/plans/2026-12-19-s16-international-eu-jp.md` (Tasks 1–21, Parts A–E)
- Ledger `.superpowers/sdd/s16/progress.md` (rulings taken during implementation, RED proofs, audit)
- Business rules: `docs/business-spec.md` §18 (`F-31`, `BR-170…198`)

## Scope & Goal

Add the four markets of P9.2 to the S15 international account without changing a US or VN assertion:

1. **Foundation:** markets `xetra`, `lse`, `paris`, `tse` (symbols `SAP.DE`, `VOD.L`, `MC.PA`, `7203.T`; exchanges `XETRA`, `LSE`, `EPA`, `TSE`), one registry `INTERNATIONAL_MARKETS`, a lunch-break window on `trading_calendar`, per-market rule sets with buy taxes, the TSE tick and daily price-limit tables.
2. **Data:** baskets from DAX 40, FTSE 100, CAC 40 and Nikkei 225; Yahoo 15-minute delayed bars for all four markets in one `ingest-intl` process; per-market freshness and degraded mode; nightly daily bars, splits and dividends per region; NAV in USD.
3. **Trading:** orders, matching, holds, T+2 settlement and close expiry per market in the market's wallet (EUR, GBP, JPY); TSE ceiling/floor (`BR-181`, `BR-184`, `BR-186`); stamp duty and FTT.
4. **Web:** labels, freshness in exchange time, GBX and yen prices, charts in exchange time, one order form for the four markets.

Non-goals held: news `eu`/`jp` (E4), realtime prices for any EU/JP symbol, auctions, short selling, margin, fractional shares, withholding tax, per-market seasons (P9.3), per-market benchmark charts, an admin page for baskets.

## Decisions locked (final state)

| # | Ruling | Final state |
|---|---|---|
| E1 | One spec, one plan, one branch, Parts A–E. | Followed; gate checks after each part (lint, type-check, depcruise, knip, contracts:check, mutation ≥ 73). |
| E2 | Implementer writes the TSE tick and price-limit tables from the JPX pages, marked ⚠; owner checks before merge. | In `20270619000003_market_rule_sets_eu_jp.sql` and `packages/contracts/market-rules/seed.json` (tenths of a yen). **⚠ owner check pending.** |
| E3 | UK stamp duty 0.5 % on every LSE buy; French FTT 0.4 % on flagged Paris buys; never on sells. | `buyTaxBps` + `buyTaxScope` (`all` / `ftt_flagged`) in `*_FEES`; `instruments.ftt` (migration `…04`); tax posted to `sys.tax` by `buyFillPostings`. Paris CSV has `ftt=false` for AIR, MT, ERF, ENX, STLAP, STMPA (**⚠ owner check**). |
| E4 | News `eu`/`jp` out of S16. | Untouched; `BR-161` and `BR-166` were done in S17. |
| D1 | Markets, suffixes, exchanges, currencies; our symbol = Yahoo symbol; index symbols `GDAXI.DE`, `FTSE.L`, `FCHI.PA`, `N225.T`. | As designed. Yahoo mapping in `international/symbols.py` (`to_yahoo_eu_jp` / `from_yahoo_eu_jp`; the US `to_yahoo` still rejects `.T`). |
| D2 | One registry; no US/VN assertion may change. | `INTERNATIONAL_MARKETS` (TS) and `international/markets.py` (Python): currency, time zone, suffix, exchanges, calendar code, universe group, benchmark, `priceScale`, `priceDivisor`, news region, `sourceLabel`, `displayName`. Helpers `INTERNATIONAL_MARKET_IDS`, `isInternationalMarket`, `marketOfExchange`. US assertions changed only additively (each recorded as a ruling). |
| D3 | Price units: `price_scale` 2 (XETRA, Paris, LSE in hundredths of a penny), 1 (TSE, tenths of a yen); money in the wallet's minor unit; one `notionalMinorUnits` with divisor us/xetra/paris 1, lse 100, tse 10; buys round up, sells down. | `packages/trading-core/src/international-money.ts` and `notional_minor_units` in Python, shared fixture (RFE10). Signature is `{ quantity, price, divisor, rounding }` (plan wins over the spec's `market` argument). The Task 20 audit found and fixed three paths that skipped it (see Drift). |
| D4 | Yahoo chart API 15-minute bars, reusing the delayed-poller protocol. | `international/yahoo_delayed_source.py` (`YahooDelayedSource`). A partial Yahoo batch raises `PartialBarsError` carrying the bars it got; the symbol is marked stale. LSE stocks must be quoted in `GBp`. |
| D5 | One process `ingest-intl`, Compose `intl-ingestor` (profile `realtime`), slots at minutes 1/16/31/46; keys `market:{m}:status`, `market:{m}:last_ok`, `sys:state:{m}`, `sys:session:{m}`. | `international/intl_ingest.py`; a failing market never stops the others. `ingest-us` untouched. |
| D6 | `trading_calendar.break_starts_at/break_ends_at`; phase `CONT` inside the session and outside the break. | Migration `…02`; `build-calendar --market {xetra,lse,paris,tse}`. `exchange_calendars` 4.13.3 already has the TSE 15:30 close (no override). TS `isInSession` and Python `SessionWindow` take an optional break; bars starting in the break are dropped by the poller and the matcher (RFE6). |
| D7 | Rule scopes `XETRA`, `LSE`, `PARIS`, `TSE` + `*_FEES`; one `CORPORATE_INTL`; US scopes byte-identical. | Migration `…03` (= `seed.json`, checked by `market-rules.db.test.ts`). `RuleSet.intl[market]` and `RuleSet.corporateIntl`. |
| D8 | Seed values (EU lot 1, tick 0.01, T+2, fees 10 bps, LSE tax 50 bps all, Paris 40 bps flagged; TSE lot 100, tick and limit tables, no tax). | As designed. |
| D9 | TSE band from the previous `ohlcv_1d` close; LO outside rejected; MKT buy holds at the ceiling; no fill at a locked limit. | `tsePriceBand` (`tse-limits.ts`) **rounds the ceiling down and the floor up to the tick** (2 834 ¥ + 500 ¥ = 3 334 ¥ is between 5 ¥ ticks, so the ceiling is 3 330,0). `loadTsePriceBand` (`trading-store/tse-band.ts`) shared by API acceptance and the worker. `matchOrderInBand` (RFE4). `ORDER_PRICE_LIMITS_UNAVAILABLE` without a previous close. |
| D10 | Matching reuses `international-matching.ts`; EU/JP bars are feed `sip`; dispatch by market. | `processInternationalBarEntry` in the matcher (15-minute stream, EU/JP only); per-market settlement triggers (`settleAccount({ market })`: one UTC instant can be T+2 in Tokyo and T+1 in New York), close-expiry timers and stale-order rollover for every `INTERNATIONAL_MARKET_IDS` entry. |
| D11 | Baskets from public constituent lists with the build date. | `data/seeds/{xetra,lse,paris,tse}_universe.csv` from Wikipedia 2026-12-19 (headers name the table dates; some Nikkei rows not seen verbatim, **⚠**). Groups `*_UNIVERSE`; `seed-international --market {m}`. |
| D12 | Order acceptance mirrors S15 R17 per market. | `apps/api/src/trading/international-market.ts`, `place-order.ts`, `trading-info.ts` (`tradingInfo.international`: market, currency, divisor, fees, resolved `buyTaxBps`, `mktHoldBps`, `refPrice`, TSE `band`). |
| D13 | Degraded per market; only the affected market stops. | `notifyMarketDegraded(deps, { market })` (dedupe `market_degraded:{m}:{since}`, payload `market`); the lunch break counts as closed. API account detail returns `marketStatuses` for all five markets; `marketStatus` stays US. RFE7. |
| D14 | `sync-international-daily --market {m}`; worker job generalising `apply-us-corporate-actions`; Dagster EU 17:30 UTC, TSE 07:30 UTC, then NAV. | `jobs/international_daily.py`; Dagster `eu_ohlcv_1d` → `trading_eu_corporate_actions` and `tse_ohlcv_1d` → `trading_tse_corporate_actions`, both before `international_portfolio_nav`. **Two worker jobs** `apply-eu-corporate-actions` (xetra, lse, paris) and `apply-tse-corporate-actions` instead of one job with a `market` argument (the internal job request carries only `tradingDate`). `applyInternationalCorporateActions(db, { market, ... })` in `trading-store/international-corporate-actions.ts`; `applyUsCorporateActions` wraps it. Yahoo `.L` dividends follow the payload currency (`GBp` × 100, `GBP` × 10 000). |
| D15 | NAV stays USD vs the S&P 500; EU/JP positions valued with D3 and the latest `fx_rates`. | Nightly `international_nav.py` (divisor down, then FX down). The API's live NAV and allocation now do the same (`positionValueUsdCents`). Missing FX skips the account (`FX:{cur}`). |
| D16 | Web order form for the four markets, labels from the registry. | `EuJpOrderForm` **beside** the untouched `UsOrderForm` (shared `order-form-parts.tsx`) so US assertions stay byte-identical. `market-display.ts`: price formatter per market, "giờ sàn" freshness outside New York, clock caption. |

## Drift since the plan

- **2026-12-19, Task 5:** EU/TSE holds are per lot (`lots × (cost + fee + tax of one lot)`) like the US policy, so 10 × 1 234,50 p holds 12 440 p, not 12 420; the fill debits 12 420 p.
- **2026-12-19, Task 12:** TSE band rounded to the tick (D9 row).
- **2026-12-19, Task 13:** market names live in the contracts registry (`displayName`) because the worker email template needs them.
- **2026-12-19, Task 14:** no standalone market-status route; `marketStatuses` on the international account detail.
- **2026-12-19, Task 17:** split cash in lieu rounds half-up after the divisor (same rule as US/VN), not down; reverse-split clawback rounds up.
- **2026-12-19, Task 20 (money audit and E2E):**
  - `persist-fill.ts` computed average cost as `qty × price` (100× on LSE, 10× on TSE); now `notionalMinorUnits(…, "up")`, and the buy tax is counted with the fee. `positions.avg_cost` is wallet minor units per share.
  - The API account NAV and the performance allocation valued every position as USD cents; now `positionValueUsdCents` (close ÷ divisor, then FX like a wallet). The allocation includes EU/JP positions by market and currency.
  - `GET /accounts/:id/orders` listed an international account on the New York date, so a TSE order placed at 01:00 UTC was invisible; without `tradingDate` it now lists each exchange's own date (`listOrdersBySession`).
  - The degraded E2E scenario (cut order 3) was not added; DB and web tests cover it.

## Architecture / file map

- **Contracts:** `markets.ts` (registry, `splitMarketSymbol` with the new suffixes), `market-rules.ts` (`intlRuleParamsSchema`, `intlFeeRuleParamsSchema`, scopes), `trading.ts` (`tradingInfo.international`, `marketStatuses`), `internal-jobs.ts` (two new job names).
- **trading-core:** `international-money.ts`, `international-session.ts`, `international-market-policy.ts` (`intlMarketPolicyFor({ market, symbol, ftt })`), `international-matching.ts` (`matchOrderInBand`), `tse-limits.ts`, `market-health.ts`, `corporate-actions.ts` / `split-clawback.ts` (optional `priceDivisor`).
- **trading-store:** `tse-band.ts`, `settlement.ts` (per market), `lifecycle.ts`, `international-corporate-actions.ts`, `orders.ts` (`listOrdersBySession`).
- **API:** `market/{queries,quotes,routes,freshness}.ts` (EU/JP are always `delayed`; `1m`/`5m` refused), `trading/{trading-info,international-market,place-order,market-phase,account-detail,international-account,routes}.ts`, `performance/international.ts`.
- **Worker:** `matcher/{matcher,apply-international-fill,apply-bar-fill,expiry,persist-fill,us-degraded-notify,us-freshness}.ts`, `eod/jobs.ts`, `notifier/email-templates.ts`.
- **Data:** `international/{markets,symbols,yahoo_delayed_source,intl_ingest,freshness,delayed_poller,market_seed,seed}.py`, `jobs/{calendar_markets,international_daily,international_nav,us_corporate_actions}.py`, `orchestration/{assets,definitions,checks}.py` (`international_calendar_freshness`), CLI `ingest-intl`, `sync-international-daily --market`, `build-calendar --market`, `seed-international --market`.
- **Web:** `international/{market-display,exchange-label,FreshnessBadge,SourceAttribution}.ts(x)`, `trading/international/{EuJpOrderForm,eu-jp-order-draft,order-form-parts,DegradedBanner,WalletsPanel}.tsx`, symbol page, quote header, legend, watchlist, ticket quote, trade page.
- **Migrations:** `20270619000001_markets_eu_jp.sql`, `…02_trading_calendar_breaks.sql`, `…03_market_rule_sets_eu_jp.sql`, `…04_instruments_ftt.sql`.
- **E2E:** `apps/web/playwright.international-tse.config.ts` (ports 5178/3009/8099/9467, Valkey db 13), `pnpm --filter @gemtrade/web test:e2e:international-tse`.

## RED proofs (RFE1–RFE10, plus later ones)

| Id | Claim | Proof |
|---|---|---|
| RFE1 | LSE money ÷ 100 | ignoring the divisor fails 5 golden cases (`international-money.golden.test.ts`); store divisor forced to 1 fails `international-corporate-actions.db.test.ts`; persist-fill divisor 1 fails 2 WEJ cases |
| RFE2/3/5 | TSE lot 100; band; taxes only where due | `international-policy-eu-jp.golden.test.ts`, `international-policy-eu-jp-guards.test.ts`, `tse-limits.golden.test.ts` (Task 5) |
| RFE4 | No fill at a locked limit | `international-matching-eu-jp.golden.test.ts` + WEJ "RFE4" (`apps/worker/src/matcher/international-eu-jp.db.test.ts`) |
| RFE6 | Lunch break | `isInSession` break off fails `international-session.golden.test.ts`; matcher break filter off fails WEJ "RFE6" |
| RFE7 | One market degraded | WEJ "RFE7", `us-degraded-notify.db.test.ts` TSE case, `market-health.test.ts`, `data/tests/test_freshness.py` |
| RFE8 | Yahoo adapter stores 15-minute-old bars, resumes | `test_yahoo_delayed_source.py`, `test_intl_ingest.py` |
| RFE9 | T+2 per market calendar | WEJ settlement case (settlement market filter off fails it) |
| RFE10 | TS = Python `notionalMinorUnits` | Python LSE divisor 1 fails 4 shared fixture cases (`data/tests/test_international_markets.py`) |
| — | Orders listed per exchange date | old New York date fails the orders case in `apps/api/src/market/international-eu-jp-routes.db.test.ts` |
| — | Web GBX / estimate | removing the GBX suffix fails 3 web tests; dropping estimate tax/rounding fails `EuJpOrderForm.test.tsx` |

## Chưa kiểm (owner, before merge or on a live session)

| Check | State |
|---|---|
| Yahoo 15-minute bar delay per market (XETRA, LSE, Paris, TSE) | chưa kiểm |
| Yahoo daily bars and events, all four markets | **checked 2026-12-20** on a local run (`sync-international-daily`, real Yahoo): XETRA 41/41, Paris 40/41, LSE 98/101, TSE 226/226; bars to 2026-12-18. The unit guard rejected `CPG.L`, `IHG.L` (Yahoo quotes them in USD), `MTLN.L` (EUR) and `MT.PA` (no currency): all four have prices since S17 (`quoteUnitsOf`, `MT.PA` through Yahoo `MT.AS`; see `market-pages-symbol-overview.md`) |
| Yahoo `GBp` payloads for LSE stocks and dividends | GBp confirmed for 98 LSE stocks (run above); LSE dividends in GBp not yet seen live |
| TSE tick and price-limit tables vs the JPX pages (E2) | ⚠ chưa kiểm |
| Paris FTT exempt list (E3) | ⚠ chưa kiểm |
| Basket CSVs vs current constituents (Nikkei rows) | ⚠ chưa kiểm |
| TSE 15:30 close | present in `exchange_calendars` 4.13.3 (Task 2); live session chưa kiểm |

## Key gotchas

- Every `quantity × price` in an international money path goes through `notionalMinorUnits`; `positions.avg_cost` and dividends are wallet minor units, prices are quote units. Grep `qty \* |quantity \* |\* price` when touching money.
- LSE prices show as `1.234,50 GBX`, TSE as `2.834,0 ¥`; wallets show `£` / `¥` minor units.
- An international account's dates differ per exchange: settlement, expiry and the default orders list use each market's own trading date.
- US keeps `marketStatus` and `UsOrderForm`; EU/JP use `marketStatuses[market]` and `EuJpOrderForm`.
- The TSE E2E needs its own Playwright stack: the replay clock only moves forward and the Tokyo session precedes New York on the same date. Stop dev api/worker first (pub/sub is shared by every Valkey db).
- New dev DBs: `pnpm db:migrate`, then `gemtrade-data build-calendar --market {xetra,lse,paris,tse}` and `seed-international --market {m}`.
