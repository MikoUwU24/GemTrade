import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import pg from "pg";

const execFileAsync = promisify(execFile);

const DEFAULT_DATABASE_URL =
  "postgres://gemtrade:gemtrade@localhost:5433/gemtrade?sslmode=disable";
const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const DATA_DIRECTORY = path.join(REPO_ROOT, "data");
const FIXTURES_DIRECTORY = path.join(DATA_DIRECTORY, "tests/fixtures");
const INSTRUMENTS_FIXTURE = path.join(
  FIXTURES_DIRECTORY,
  "dnse_instruments_sto_st.json",
);
const FPT_OHLC_FIXTURE = path.join(FIXTURES_DIRECTORY, "dnse_ohlc_fpt.json");
// CI never runs dbt, so the gold tables come from the DDL the API DB tests use
// (kept in sync with the dbt models by data/tests/test_screener_snapshot.py).
const GOLD_SNAPSHOT_DDL = path.join(
  REPO_ROOT,
  "apps/api/test-fixtures/gold-screener-snapshot.sql",
);

const FPT_SYMBOL = "FPT";
const VNINDEX_SYMBOL = "VNINDEX";
const VND_PER_THOUSAND = 1000;
const VN_UTC_OFFSET_SECONDS = 25_200;
const MILLISECONDS_PER_SECOND = 1000;
const MILLISECONDS_PER_DAY = 86_400_000;
const ISO_DATE_LENGTH = 10;
const SATURDAY_DAY = 6;
const SUNDAY_DAY = 0;
const WARMUP_BAR_COUNT = 50;
const WARMUP_BASE_PRICE = 96_000;
const WARMUP_TREND_STEP = 180;
const WARMUP_WAVE_PERIOD = 3;
const WARMUP_WAVE_AMPLITUDE = 400;
const WARMUP_EVEN_DELTA = 350;
const WARMUP_ODD_DELTA = -200;
const WARMUP_HIGH_SPREAD = 500;
const WARMUP_LOW_SPREAD = 450;
const WARMUP_VOLUME = 1_200_000;
const PARITY_DIVISOR = 2;
const INDEX_PRICE_SCALE = 2;
const STOCK_PRICE_SCALE = 0;
const OHLC_SOURCE = "dnse_lightspeed";
const E2E_UPCOMING_SEASON_CASH = 1_000_000_000;
export const E2E_UPCOMING_SEASON_ID = "e2e00000-0000-4000-8000-000000000001";
export const E2E_UPCOMING_SEASON_NAME = "Mùa Giải E2E Sắp Diễn Ra";
const E2E_UPCOMING_SEASON_STARTS_ON = "2035-01-01";
const E2E_UPCOMING_SEASON_ENDS_ON = "2035-01-31";
// FPT snapshot values chosen to pass every condition of the "Giá trị" preset.
const VALUE_PRESET_MATCH = {
  pe: 10,
  pb: 1.2,
  roe: 0.2,
  avgTradedValue20d: 120_000_000_000,
} as const;

interface DnseInstrumentRecord {
  readonly symbol: string;
  readonly shortName?: string;
  readonly name?: string;
}

interface DnseInstrumentsPayload {
  readonly data: readonly DnseInstrumentRecord[];
}

interface DnseOhlcPayload {
  readonly t: readonly number[];
  readonly o: readonly number[];
  readonly h: readonly number[];
  readonly l: readonly number[];
  readonly c: readonly number[];
  readonly v: readonly number[];
}

interface DailyBar {
  readonly date: string;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
}

function unixSecondsToVietnamDate(timestampSeconds: number): string {
  const shiftedMilliseconds =
    (timestampSeconds + VN_UTC_OFFSET_SECONDS) * MILLISECONDS_PER_SECOND;
  return new Date(shiftedMilliseconds).toISOString().slice(0, ISO_DATE_LENGTH);
}

function buildWarmupBars(firstFixtureDate: string): readonly DailyBar[] {
  const dates: string[] = [];
  let cursorMilliseconds = Date.parse(`${firstFixtureDate}T00:00:00.000Z`);
  while (dates.length < WARMUP_BAR_COUNT) {
    cursorMilliseconds -= MILLISECONDS_PER_DAY;
    const candidate = new Date(cursorMilliseconds);
    const dayOfWeek = candidate.getUTCDay();
    if (dayOfWeek !== SATURDAY_DAY && dayOfWeek !== SUNDAY_DAY) {
      dates.push(candidate.toISOString().slice(0, ISO_DATE_LENGTH));
    }
  }
  dates.reverse();

  return dates.map((date, index) => {
    const wave = ((index % WARMUP_WAVE_PERIOD) - 1) * WARMUP_WAVE_AMPLITUDE;
    const open = WARMUP_BASE_PRICE + index * WARMUP_TREND_STEP + wave;
    const close =
      open +
      (index % PARITY_DIVISOR === 0 ? WARMUP_EVEN_DELTA : WARMUP_ODD_DELTA);
    return {
      date,
      open,
      high: Math.max(open, close) + WARMUP_HIGH_SPREAD,
      low: Math.min(open, close) - WARMUP_LOW_SPREAD,
      close,
      volume: WARMUP_VOLUME,
    };
  });
}

async function loadFptName(): Promise<string> {
  const raw = await readFile(INSTRUMENTS_FIXTURE, "utf8");
  const parsed = JSON.parse(raw) as DnseInstrumentsPayload;
  const fpt = parsed.data.find((entry) => entry.symbol === FPT_SYMBOL);
  if (!fpt) {
    throw new Error(
      `Fixture ${INSTRUMENTS_FIXTURE} does not contain ${FPT_SYMBOL}.`,
    );
  }
  return fpt.name ?? fpt.shortName ?? FPT_SYMBOL;
}

async function loadFptDailyBars(): Promise<readonly DailyBar[]> {
  const raw = await readFile(FPT_OHLC_FIXTURE, "utf8");
  const parsed = JSON.parse(raw) as DnseOhlcPayload;
  if (parsed.t.length === 0) {
    throw new Error(`Fixture ${FPT_OHLC_FIXTURE} has no OHLC bars.`);
  }
  const fixtureBars: DailyBar[] = parsed.t.map((timestamp, index) => ({
    date: unixSecondsToVietnamDate(timestamp),
    open: Math.round(parsed.o[index]! * VND_PER_THOUSAND),
    high: Math.round(parsed.h[index]! * VND_PER_THOUSAND),
    low: Math.round(parsed.l[index]! * VND_PER_THOUSAND),
    close: Math.round(parsed.c[index]! * VND_PER_THOUSAND),
    volume: Math.round(parsed.v[index]!),
  }));
  const warmupBars = buildWarmupBars(fixtureBars[0]!.date);
  return [...warmupBars, ...fixtureBars];
}

async function seedInstruments(
  client: pg.Client,
  fptName: string,
): Promise<void> {
  await client.query(
    `INSERT INTO instruments (symbol, exchange, name, kind, price_scale, status)
     VALUES ($1, 'HOSE', $2, 'stock', $3, 'listed'),
            ($4, 'INDEX', 'VN-Index', 'index', $5, 'listed')
     ON CONFLICT (symbol) DO NOTHING`,
    [FPT_SYMBOL, fptName, STOCK_PRICE_SCALE, VNINDEX_SYMBOL, INDEX_PRICE_SCALE],
  );
}

async function seedFptOhlcv(
  client: pg.Client,
  bars: readonly DailyBar[],
): Promise<void> {
  for (const bar of bars) {
    await client.query(
      `INSERT INTO ohlcv_1d (symbol, date, open, high, low, close, volume, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (symbol, date) DO NOTHING`,
      [
        FPT_SYMBOL,
        bar.date,
        bar.open,
        bar.high,
        bar.low,
        bar.close,
        bar.volume,
        OHLC_SOURCE,
      ],
    );
  }
}

async function ensureGoldSnapshotTables(client: pg.Client): Promise<void> {
  const ddl = await readFile(GOLD_SNAPSHOT_DDL, "utf8");
  await client.query("CREATE SCHEMA IF NOT EXISTS gold");
  await client.query(
    ddl.replaceAll("CREATE TABLE ", "CREATE TABLE IF NOT EXISTS "),
  );
}

/**
 * Adds one FPT row only when the snapshot is empty: a dev DB already built by
 * dbt keeps its real data untouched.
 */
async function seedFptScreenerSnapshot(
  client: pg.Client,
  lastBar: DailyBar,
): Promise<void> {
  await ensureGoldSnapshotTables(client);
  await client.query(
    `INSERT INTO gold.screener_snapshot
       (as_of, symbol, exchange, kind, price_date, price, volume,
        pe, pb, roe, avg_traded_value_20d, built_at)
     SELECT $1::date, $2, 'HOSE', 'stock', $1::date, $3, $4, $5, $6, $7, $8, now()
     WHERE NOT EXISTS (SELECT 1 FROM gold.screener_snapshot)`,
    [
      lastBar.date,
      FPT_SYMBOL,
      lastBar.close,
      lastBar.volume,
      VALUE_PRESET_MATCH.pe,
      VALUE_PRESET_MATCH.pb,
      VALUE_PRESET_MATCH.roe,
      VALUE_PRESET_MATCH.avgTradedValue20d,
    ],
  );
}

async function computeFptIndicators(databaseUrl: string): Promise<void> {
  try {
    await execFileAsync(
      "uv",
      ["run", "gemtrade-data", "compute-indicators", "--symbols", FPT_SYMBOL],
      {
        cwd: DATA_DIRECTORY,
        env: { ...process.env, DATABASE_URL: databaseUrl },
      },
    );
  } catch (error) {
    throw new Error(
      `Failed to run gemtrade-data compute-indicators for ${FPT_SYMBOL}.`,
      { cause: error },
    );
  }
}

async function seedUpcomingSeason(client: pg.Client): Promise<void> {
  await client.query(
    `INSERT INTO public.seasons
       (id, name, market, starts_on, ends_on, account_kind, initial_cash, rules)
     VALUES ($1, $2, 'vn', $3::date, $4::date, 'base', $5, '{}'::jsonb)
     ON CONFLICT (id) DO NOTHING`,
    [
      E2E_UPCOMING_SEASON_ID,
      E2E_UPCOMING_SEASON_NAME,
      E2E_UPCOMING_SEASON_STARTS_ON,
      E2E_UPCOMING_SEASON_ENDS_ON,
      E2E_UPCOMING_SEASON_CASH,
    ],
  );
}

/**
 * Idempotent Playwright globalSetup: ensures FPT, VNINDEX, daily OHLCV bars
 * (with enough warmup history for RSI 14 and Bollinger Bands 20), and
 * `indicators_daily` and a `gold.screener_snapshot` row exist in `DATABASE_URL`.
 */
export default async function globalSetup(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL;
  const [fptName, bars] = await Promise.all([
    loadFptName(),
    loadFptDailyBars(),
  ]);

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await seedInstruments(client, fptName);
    await seedFptOhlcv(client, bars);
    await seedFptScreenerSnapshot(client, bars.at(-1)!);
    await seedUpcomingSeason(client);
  } finally {
    await client.end();
  }

  await computeFptIndicators(databaseUrl);
}
