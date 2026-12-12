import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import {
  ALERTS_CHANGED_CHANNEL,
  alertChangeEventSchema,
  alertChangeOpSchema,
  alertModeSchema,
  alertOperatorSchema,
  alertStatusSchema,
  alertTimeframeSchema,
  backtestEquityPointSchema,
  backtestExitReasonSchema,
  backtestMetricsSchema,
  backtestResultSchema,
  backtestSpecSchema,
  backtestStatusSchema,
  backtestTradeSchema,
  backtestUniverseSchema,
  barEventSchema,
  benchmarkSymbolSchema,
  clauseSchema,
  clockEventSchema,
  conditionSchema,
  derivativeMoneynessSchema,
  derivativeScreenQuerySchema,
  derivativeScreenResultSchema,
  derivativeScreenRowSchema,
  foreignFlowSchema,
  foreignDailySchema,
  foreignLatestResponseSchema,
  foreignHistoryResponseSchema,
  foreignTopResponseSchema,
  freshnessClassSchema,
  freshnessSchema,
  fxOrderListResponseSchema,
  fxOrderSchema,
  fxOrderStatusSchema,
  timeSalesRowSchema,
  timeSalesResponseSchema,
  INDICATOR_CATALOG,
  indicatorParamsSchema,
  internalJobRequestSchema,
  internalJobResultSchema,
  internationalAccountSchema,
  marketSchema,
  marketStatusSchema,
  marketStatusValueSchema,
  currencySchema,
  notificationTypeSchema,
  openInternationalAccountResponseSchema,
  operandSchema,
  performanceMetricsSchema,
  quoteSchema,
  screenConditionSchema,
  screenerBooleanFieldSchema,
  screenerEnumFieldSchema,
  screenerFieldIdSchema,
  screenerNumericFieldSchema,
  screenPriceSourceSchema,
  screenQuerySchema,
  screenResultSchema,
  screenRowSchema,
  screenSortDirectionSchema,
  screenSortFieldSchema,
  screenSortSchema,
  sessionEventSchema,
  sourceSwitchEventSchema,
  tickSchema,
  walletBalanceSchema,
  walletCurrencySchema,
} from "../dist/index.js";

const JSON_INDENT = 2;
const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = join(PACKAGE_DIR, "..", "..");
const GENERATED_DIR = join(PACKAGE_DIR, "generated");
const CATALOG_PATH = join(GENERATED_DIR, "indicator-catalog.json");
const BUNDLE_SCHEMA_PATH = join(GENERATED_DIR, "schema", "contracts.schema.json");
const PYTHON_CONTRACTS_DIR = join(REPO_ROOT, "data", "src", "gemtrade_data", "contracts");
const PYTHON_MODELS_PATH = join(PYTHON_CONTRACTS_DIR, "_generated.py");
const CHANNELS_PATH = join(GENERATED_DIR, "channels.json");

// Valkey channel names both planes use; JSON Schema has no place for bare constants.
const VALKEY_CHANNELS = { alertsChanged: ALERTS_CHANGED_CHANNEL };

const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, undefined, JSON_INDENT)}\n`);
};

// Paths are passed relative to the repo root so the header datamodel-codegen writes
// is identical on every machine; otherwise `contracts:check` would report drift.
const runInRepo = (command, args) => {
  execFileSync(command, args, { cwd: REPO_ROOT, stdio: "inherit" });
};

const fromRepoRoot = (path) => relative(REPO_ROOT, path);

// One bundle keeps every generated pydantic model in a single module; each entry
// becomes a class named after its key.
const SCHEMA_BUNDLE_MEMBERS = {
  IndicatorParams: indicatorParamsSchema,
  Tick: tickSchema,
  SessionEvent: sessionEventSchema,
  ClockEvent: clockEventSchema,
  SourceSwitchEvent: sourceSwitchEventSchema,
  Quote: quoteSchema,
  BarEvent: barEventSchema,
  InternalJobRequest: internalJobRequestSchema,
  InternalJobResult: internalJobResultSchema,
  AlertOperator: alertOperatorSchema,
  AlertTimeframe: alertTimeframeSchema,
  AlertMode: alertModeSchema,
  AlertStatus: alertStatusSchema,
  Operand: operandSchema,
  Clause: clauseSchema,
  Condition: conditionSchema,
  AlertChangeOp: alertChangeOpSchema,
  AlertChangeEvent: alertChangeEventSchema,
  ScreenerNumericField: screenerNumericFieldSchema,
  ScreenerEnumField: screenerEnumFieldSchema,
  ScreenerBooleanField: screenerBooleanFieldSchema,
  ScreenerFieldId: screenerFieldIdSchema,
  ScreenCondition: screenConditionSchema,
  ScreenSortField: screenSortFieldSchema,
  ScreenSortDirection: screenSortDirectionSchema,
  ScreenSort: screenSortSchema,
  ScreenQuery: screenQuerySchema,
  ScreenPriceSource: screenPriceSourceSchema,
  ScreenRow: screenRowSchema,
  ScreenResult: screenResultSchema,
  DerivativeScreenQuery: derivativeScreenQuerySchema,
  DerivativeMoneyness: derivativeMoneynessSchema,
  DerivativeScreenRow: derivativeScreenRowSchema,
  DerivativeScreenResult: derivativeScreenResultSchema,
  PerformanceMetrics: performanceMetricsSchema,
  BenchmarkSymbol: benchmarkSymbolSchema,
  NotificationType: notificationTypeSchema,
  BacktestStatus: backtestStatusSchema,
  BacktestExitReason: backtestExitReasonSchema,
  BacktestUniverse: backtestUniverseSchema,
  BacktestSpec: backtestSpecSchema,
  BacktestEquityPoint: backtestEquityPointSchema,
  BacktestTrade: backtestTradeSchema,
  BacktestMetrics: backtestMetricsSchema,
  BacktestResult: backtestResultSchema,
  ForeignFlow: foreignFlowSchema,
  ForeignDaily: foreignDailySchema,
  ForeignLatestResponse: foreignLatestResponseSchema,
  ForeignHistoryResponse: foreignHistoryResponseSchema,
  ForeignTopResponse: foreignTopResponseSchema,
  TimeSalesRow: timeSalesRowSchema,
  TimeSalesResponse: timeSalesResponseSchema,
  Market: marketSchema,
  Currency: currencySchema,
  WalletCurrency: walletCurrencySchema,
  FreshnessClass: freshnessClassSchema,
  Freshness: freshnessSchema,
  MarketStatusValue: marketStatusValueSchema,
  MarketStatus: marketStatusSchema,
  WalletBalance: walletBalanceSchema,
  InternationalAccount: internationalAccountSchema,
  OpenInternationalAccountResponse: openInternationalAccountResponseSchema,
  FxOrderStatus: fxOrderStatusSchema,
  FxOrder: fxOrderSchema,
  FxOrderListResponse: fxOrderListResponseSchema,
};

const BUNDLE_MEMBER_NAMES = new Set(Object.keys(SCHEMA_BUNDLE_MEMBERS));

// Replace nested copies of bundle members with $ref so datamodel-codegen reuses
// the canonical Pydantic class instead of emitting numbered duplicates.
const deduplicateBundleReferences = (node, isRoot = false) => {
  if (Array.isArray(node)) {
    return node.map((item) => deduplicateBundleReferences(item));
  }
  if (node === null || typeof node !== "object") {
    return node;
  }
  if (!isRoot && typeof node.title === "string" && BUNDLE_MEMBER_NAMES.has(node.title)) {
    return { $ref: `#/$defs/${node.title}` };
  }
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => [key, deduplicateBundleReferences(value)]),
  );
};

const buildSchemaBundle = () => {
  const defs = Object.fromEntries(
    Object.entries(SCHEMA_BUNDLE_MEMBERS).map(([name, schema]) => {
      const definition = { ...z.toJSONSchema(schema), title: name };
      delete definition.$schema;
      return [name, deduplicateBundleReferences(definition, true)];
    }),
  );
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $ref: "#/$defs/IndicatorParams",
    $defs: defs,
  };
};

const generatePythonModels = () => {
  const output = fromRepoRoot(PYTHON_MODELS_PATH);
  runInRepo("uv", [
    "run",
    "--project",
    "data",
    "datamodel-codegen",
    "--input",
    fromRepoRoot(BUNDLE_SCHEMA_PATH),
    "--input-file-type",
    "jsonschema",
    "--output-model-type",
    "pydantic_v2.BaseModel",
    "--target-python-version",
    "3.12",
    "--field-constraints",
    "--strict-types",
    "int",
    "str",
    "bool",
    "float",
    "--use-title-as-name",
    "--disable-timestamp",
    "--no-formatters",
    "--output",
    output,
  ]);
  // Format first: ruff check reports long lines that only the formatter can wrap.
  runInRepo("uv", ["run", "--project", "data", "ruff", "format", "--quiet", output]);
  runInRepo("uv", ["run", "--project", "data", "ruff", "check", "--fix", "--quiet", output]);
};

writeJson(CATALOG_PATH, INDICATOR_CATALOG);
writeJson(BUNDLE_SCHEMA_PATH, buildSchemaBundle());
writeJson(CHANNELS_PATH, VALKEY_CHANNELS);
mkdirSync(PYTHON_CONTRACTS_DIR, { recursive: true });
copyFileSync(CATALOG_PATH, join(PYTHON_CONTRACTS_DIR, "indicator_catalog.json"));
copyFileSync(CHANNELS_PATH, join(PYTHON_CONTRACTS_DIR, "channels.json"));
generatePythonModels();
