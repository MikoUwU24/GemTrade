# Web UI redesign, light and dark themes (merged spec + plan)

**Status:** In review on `feat/ui-redesign` (PR to `main`, rebased on `bb49fd7`). Verify against `apps/web/src/{theme,market,pages}` and `docs/srs/06-web.md` before relying on it.

**Source files merged:** none; designed directly from the user's request (TradingView and cophieu68 as references).

## Scope and goal

Make the web app look and behave like a stock site: a themed shell, live index strip, market overview, interactive board and a chart page with quote context. Presentation only: no API, contract or data-plane change. Touches the surfaces of F-02, F-03, F-07, F-08, F-10; their rules are unchanged.

## Decisions locked

| Decision | Why |
|---|---|
| Neutral slate surfaces; blue only for actions; the five exchange colours are the only other saturated hues | Price state must be readable at a glance in both themes |
| Signature element `LimitRail` (price between floor and ceiling) reused on board, movers, symbol, ticket | Specific to the Vietnamese daily band |
| Archivo Variable, one family in two widths, self-hosted | Vietnamese glyphs, dense figures, no third-party font request |
| Landing search replaced by the overview; search lives in the header on every page | One combobox named "Tìm mã" per page (E2E relies on it) |
| Traded value is `px × vol` | The feed has no turnover field, so it is an approximation and is labelled so |
| Aggregates sample the store at 1 Hz; offscreen rows refresh over REST every 15 s | Keeps BoardTable's windowed subscriptions (BR load limits) |

## Key gotchas

- `index.html` inline script duplicates the storage key and default rule of `theme.ts`.
- `useBoardRows().symbols` and `useBoardView().arranged` keep their identity until content changes: BoardTable re-subscribes on every new array.
- `ChartSurface` gained `setPalette`; every fake must implement it.
- Profit/loss classes are `text-up`/`text-down` (E2E asserts `text-up`).
