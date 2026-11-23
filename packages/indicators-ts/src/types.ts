export type Stream<I, O> = { next(input: I): O };
export type Hlc = { high: number; low: number; close: number };
export type OhlcvSeries = {
  high: number[];
  low: number[];
  close: number[];
  volume: number[];
};
export type MacdPoint = { macd: number; signal: number | null; hist: number | null };
export type BandPoint = { upper: number; middle: number; lower: number };
export type StochPoint = { k: number; d: number | null };
