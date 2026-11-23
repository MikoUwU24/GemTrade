import { z } from "zod";

export const INDICATOR_IDS = [
  "sma",
  "ema",
  "rsi",
  "macd",
  "bollinger",
  "stochastic",
  "atr",
  "volumeMa",
] as const;

export type IndicatorId = (typeof INDICATOR_IDS)[number];

export interface ParameterSpec<Name extends string = string> {
  readonly name: Name;
  readonly min: number;
  readonly max: number;
  readonly default: number;
  readonly integer: boolean;
}

type ParameterRange = Pick<ParameterSpec, "min" | "max" | "default">;

const integerParameter = <const Name extends string>(
  name: Name,
  range: ParameterRange,
): ParameterSpec<Name> => ({ name, ...range, integer: true });

const decimalParameter = <const Name extends string>(
  name: Name,
  range: ParameterRange,
): ParameterSpec<Name> => ({ name, ...range, integer: false });

const toNumberSchema = ({ min, max, integer }: ParameterSpec): z.ZodNumber => {
  const bounded = z.number().min(min).max(max);
  return integer ? bounded.int() : bounded;
};

type ParamsShape<Id extends string, Name extends string> = { id: z.ZodLiteral<Id> } & {
  [Field in Name]: z.ZodNumber;
};

// Builds the Zod branch from the same ParameterSpec list the catalog publishes, so the
// UI form ranges and the validator cannot drift apart.
const paramsObject = <const Id extends string, const Name extends string>(
  id: Id,
  params: readonly ParameterSpec<Name>[],
) => {
  const fields = Object.fromEntries(params.map((spec) => [spec.name, toNumberSchema(spec)]));
  const title = `${id.charAt(0).toUpperCase()}${id.slice(1)}Params`;
  return z.strictObject({ id: z.literal(id), ...fields } as ParamsShape<Id, Name>).meta({ title });
};

const SMA_PARAMS = [integerParameter("n", { min: 2, max: 200, default: 20 })];
const EMA_PARAMS = [integerParameter("n", { min: 2, max: 200, default: 12 })];
const RSI_PARAMS = [integerParameter("n", { min: 2, max: 50, default: 14 })];
// Business spec only fixes fast < slow <= 100; the remaining bounds are plan decisions.
const MACD_PARAMS = [
  integerParameter("fast", { min: 2, max: 99, default: 12 }),
  integerParameter("slow", { min: 3, max: 100, default: 26 }),
  integerParameter("signal", { min: 2, max: 50, default: 9 }),
];
const BOLLINGER_PARAMS = [
  integerParameter("n", { min: 5, max: 100, default: 20 }),
  decimalParameter("k", { min: 1, max: 3, default: 2 }),
];
// Business spec only bounds %K; smoothing and %D bounds are plan decisions.
const STOCHASTIC_PARAMS = [
  integerParameter("k", { min: 5, max: 50, default: 14 }),
  integerParameter("smooth", { min: 1, max: 10, default: 3 }),
  integerParameter("d", { min: 1, max: 10, default: 3 }),
];
const ATR_PARAMS = [integerParameter("n", { min: 2, max: 50, default: 14 })];
const VOLUME_MA_PARAMS = [integerParameter("n", { min: 2, max: 100, default: 20 })];

const macdSchema = paramsObject("macd", MACD_PARAMS).refine(({ fast, slow }) => fast < slow, {
  message: "MACD fast period must be shorter than slow period",
  path: ["fast"],
});

export const indicatorParamsSchema = z.discriminatedUnion("id", [
  paramsObject("sma", SMA_PARAMS),
  paramsObject("ema", EMA_PARAMS),
  paramsObject("rsi", RSI_PARAMS),
  macdSchema,
  paramsObject("bollinger", BOLLINGER_PARAMS),
  paramsObject("stochastic", STOCHASTIC_PARAMS),
  paramsObject("atr", ATR_PARAMS),
  paramsObject("volumeMa", VOLUME_MA_PARAMS),
]).meta({ title: "IndicatorParams" });

export type IndicatorParams = z.infer<typeof indicatorParamsSchema>;

export interface IndicatorSpec {
  readonly id: IndicatorId;
  readonly label: string;
  readonly params: readonly ParameterSpec[];
  readonly outputs: readonly string[];
  readonly defaults: readonly IndicatorParams[];
}

type SpecFor<Id extends IndicatorId> = IndicatorSpec & {
  readonly id: Id;
  readonly defaults: readonly Extract<IndicatorParams, { id: Id }>[];
};

// Ties each entry's defaults to its own id so a typo like `{ id: "ema" }` inside the SMA entry fails to compile.
const defineSpec = <Id extends IndicatorId>(spec: SpecFor<Id>): IndicatorSpec => spec;

const SINGLE_OUTPUT = ["value"];

export const INDICATOR_CATALOG: readonly IndicatorSpec[] = [
  defineSpec({
    id: "sma",
    label: "SMA",
    params: SMA_PARAMS,
    outputs: SINGLE_OUTPUT,
    defaults: [
      { id: "sma", n: 20 },
      { id: "sma", n: 50 },
      { id: "sma", n: 200 },
    ],
  }),
  defineSpec({
    id: "ema",
    label: "EMA",
    params: EMA_PARAMS,
    outputs: SINGLE_OUTPUT,
    defaults: [
      { id: "ema", n: 12 },
      { id: "ema", n: 26 },
    ],
  }),
  defineSpec({
    id: "rsi",
    label: "RSI",
    params: RSI_PARAMS,
    outputs: SINGLE_OUTPUT,
    defaults: [{ id: "rsi", n: 14 }],
  }),
  defineSpec({
    id: "macd",
    label: "MACD",
    params: MACD_PARAMS,
    outputs: ["macd", "signal", "hist"],
    defaults: [{ id: "macd", fast: 12, slow: 26, signal: 9 }],
  }),
  defineSpec({
    id: "bollinger",
    label: "Bollinger Bands",
    params: BOLLINGER_PARAMS,
    outputs: ["upper", "middle", "lower"],
    defaults: [{ id: "bollinger", n: 20, k: 2 }],
  }),
  defineSpec({
    id: "stochastic",
    label: "Stochastic",
    params: STOCHASTIC_PARAMS,
    outputs: ["k", "d"],
    defaults: [{ id: "stochastic", k: 14, smooth: 3, d: 3 }],
  }),
  defineSpec({
    id: "atr",
    label: "ATR",
    params: ATR_PARAMS,
    outputs: SINGLE_OUTPUT,
    defaults: [{ id: "atr", n: 14 }],
  }),
  defineSpec({
    id: "volumeMa",
    label: "Volume MA",
    params: VOLUME_MA_PARAMS,
    outputs: SINGLE_OUTPUT,
    defaults: [{ id: "volumeMa", n: 20 }],
  }),
];
