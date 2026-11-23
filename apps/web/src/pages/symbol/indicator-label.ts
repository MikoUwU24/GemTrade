import { INDICATOR_CATALOG, type IndicatorId, type IndicatorParams, type IndicatorSpec } from "@gemtrade/contracts";

export const CATALOG_BY_ID: ReadonlyMap<IndicatorId, IndicatorSpec> = new Map(
  INDICATOR_CATALOG.map((spec) => [spec.id, spec]),
);

/** Short label such as `MACD 12,26,9`, with parameters in catalog order. */
export function indicatorLabel(params: IndicatorParams): string {
  const spec = CATALOG_BY_ID.get(params.id);
  const values = (spec?.params ?? []).map((parameter) => String(params[parameter.name as keyof IndicatorParams]));
  return `${spec?.label ?? params.id} ${values.join(",")}`;
}
