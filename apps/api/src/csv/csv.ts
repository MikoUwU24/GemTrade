export type CsvCellValue = string | number | boolean | null;

const UTF8_BOM = "﻿";
const CSV_LINE_ENDING = "\r\n";
const CSV_NEEDS_QUOTING_PATTERN = /[,"\r\n]/;
// Excel and LibreOffice evaluate a text cell starting with one of these as a formula (CSV injection).
const FORMULA_TRIGGER_PATTERN = /^[=+\-@\t\r]/;
const FORMULA_GUARD = "'";

function neutralizeFormula(text: string): string {
  return FORMULA_TRIGGER_PATTERN.test(text) ? `${FORMULA_GUARD}${text}` : text;
}

export function escapeCsvCell(value: CsvCellValue): string {
  if (value === null) return "";
  // Only text can carry a formula; numbers stay raw so negative values remain numeric.
  const text = typeof value === "string" ? neutralizeFormula(value) : String(value);
  if (!CSV_NEEDS_QUOTING_PATTERN.test(text)) return text;
  return `"${text.replaceAll('"', '""')}"`;
}

export function formatCsvLine(cells: readonly CsvCellValue[]): string {
  return `${cells.map(escapeCsvCell).join(",")}${CSV_LINE_ENDING}`;
}

/** RFC 4180 lines with a UTF-8 BOM so Excel opens Vietnamese headers correctly. */
export async function* toCsvLines<T>(
  header: readonly string[],
  rows: AsyncIterable<T> | Iterable<T>,
  toCells: (row: T) => readonly CsvCellValue[],
): AsyncIterable<string> {
  yield `${UTF8_BOM}${formatCsvLine(header)}`;
  for await (const row of rows) yield formatCsvLine(toCells(row));
}
