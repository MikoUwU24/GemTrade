import type { ScreenerFieldId, ScreenRow } from "@gemtrade/contracts";

import { type CsvCellValue, toCsvLines } from "../csv/csv.js";

const BASE_CSV_COLUMNS = [
  "symbol",
  "exchange",
  "kind",
  "company_type",
  "industry",
  "price_source",
] as const;

function rowToCsvCells(row: ScreenRow, fields: readonly ScreenerFieldId[]): CsvCellValue[] {
  return [
    row.symbol,
    row.exchange,
    row.kind,
    row.companyType,
    row.industry,
    row.priceSource,
    ...fields.map((field) => row.values[field] ?? null),
  ];
}

export function screenRowsToCsv(
  rows: AsyncIterable<ScreenRow>,
  fields: readonly ScreenerFieldId[],
): AsyncIterable<string> {
  return toCsvLines([...BASE_CSV_COLUMNS, ...fields], rows, (row) => rowToCsvCells(row, fields));
}
