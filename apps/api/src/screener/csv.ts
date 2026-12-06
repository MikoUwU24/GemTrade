import type { ScreenerFieldId, ScreenRow } from "@gemtrade/contracts";

type CsvCellValue = string | number | boolean | null;

const UTF8_BOM = "\uFEFF";
const CSV_LINE_ENDING = "\r\n";
const CSV_NEEDS_QUOTING_PATTERN = /[,"\r\n]/;

const BASE_CSV_COLUMNS = [
  "symbol",
  "exchange",
  "kind",
  "company_type",
  "industry",
  "price_source",
] as const;

export function escapeCsvCell(value: CsvCellValue): string {
  if (value === null) return "";
  const text = String(value);
  if (!CSV_NEEDS_QUOTING_PATTERN.test(text)) return text;
  return `"${text.replaceAll('"', '""')}"`;
}

function formatCsvLine(cells: readonly CsvCellValue[]): string {
  return `${cells.map(escapeCsvCell).join(",")}${CSV_LINE_ENDING}`;
}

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

export async function* screenRowsToCsv(
  rows: AsyncIterable<ScreenRow>,
  fields: readonly ScreenerFieldId[],
): AsyncIterable<string> {
  yield `${UTF8_BOM}${formatCsvLine([...BASE_CSV_COLUMNS, ...fields])}`;
  for await (const row of rows) {
    yield formatCsvLine(rowToCsvCells(row, fields));
  }
}
