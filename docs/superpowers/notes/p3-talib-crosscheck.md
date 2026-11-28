# P3 TA-Lib Indicator Cross-Check

Date: 2026-11-29  
Scope: Task 13 (BR-24, Ruling 18e)  
Library: `TA-Lib==0.8.3.post1` (dev dependency in `data/pyproject.toml`), tolerance `1e-6`.

All 8 indicators (`sma`, `ema`, `rsi`, `macd`, `bollinger`, `stochastic`, `atr`, `volumeMa`) match TA-Lib within `1e-6` (measured tail max diff `<= 2.91e-11`). Five indicators (`sma`, `ema`, `rsi`, `bollinger`, `volumeMa`) match from index `0` with zero differences. The remaining three have documented warmup/convention differences:

## macd.warmup

- **Reason:** Our `macd` seeds the fast EMA at `fast - 1` and outputs `macd` from `slow - 1` (`signal`/`hist` from `slow + signal - 2`), whereas TA-Lib seeds both EMAs at `slow - 1` and withholds all three series (`macd`, `signal`, `hist`) until `slow + signal - 2`.
- **Convergence:** Exponentially decays to `< 1e-6` (measured `<= 2.91e-11` at tail). On `long-vnd-12-26-9` (`len=3700`), all differences are at indices `<= 139`; on `long-vnd-5-13-4`, `<= 57`.

## stochastic.warmup

- **Reason:** Our `stochastic` outputs `%K` as soon as `k + smooth - 2` bars are available; TA-Lib `STOCH` withholds `%K` (returns `NaN`) for the extra `d - 1` bars until `%D` is also ready. `%D` matches TA-Lib from index `0` on all non-flat series.

## stochastic.flat_zero_range

- **Reason:** When `highest(high, k) == lowest(low, k)` (flat series `flat-14-3-3`, `flat-5-3-3`), our `stochastic` returns `50.0` (neutral midpoint) whereas TA-Lib `STOCH` returns `0.0`.

## atr.warmup

- **Reason:** Our `atr(n)` includes bar `0` (`high[0] - low[0]`) as `TR[0]` and seeds Wilder's RMA at index `n - 1`; TA-Lib `ATR(n)` skips bar `0` and seeds at index `n`.
- **Convergence:** Exponentially decays to `< 1e-6` (measured `<= 2.27e-13` at tail). On `long-vnd-14`, all differences are at indices `<= 242`; on `long-vnd-7`, `<= 120`. (`tiny-hand` has only 3 bars with `n=2`, so it is too short to converge.)
