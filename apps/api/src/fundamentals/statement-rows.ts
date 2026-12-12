/**
 * F-25 statement rows per company type. Item codes are Vietcap field codes stored in
 * financial_items / financial_statements, verified against the recorded metrics fixtures
 * (data/tests/fixtures/vietcap/*metrics.json) in S14 Task 1; labels are the Vietnamese titles.
 */
export type StatementKind = "income_statement" | "balance_sheet" | "cash_flow";
export type CompanyType = "normal" | "bank" | "insurance" | "securities";

export interface StatementRowSpec {
  readonly statement: StatementKind;
  readonly itemCode: string;
  readonly label: string;
}

const BALANCE_AND_CASH: readonly StatementRowSpec[] = [
  { statement: "balance_sheet", itemCode: "bsa53", label: "Tổng cộng tài sản" },
  { statement: "balance_sheet", itemCode: "bsa78", label: "Vốn chủ sở hữu" },
  { statement: "balance_sheet", itemCode: "bsa54", label: "Nợ phải trả" },
  { statement: "cash_flow", itemCode: "cfa18", label: "Lưu chuyển tiền thuần từ hoạt động kinh doanh" },
];

const PARENT_PROFIT: StatementRowSpec = {
  statement: "income_statement",
  itemCode: "isa22",
  label: "Lợi nhuận sau thuế của cổ đông công ty mẹ",
};

const NORMAL_ROWS: readonly StatementRowSpec[] = [
  { statement: "income_statement", itemCode: "isa3", label: "Doanh thu thuần" },
  { statement: "income_statement", itemCode: "isa5", label: "Lợi nhuận gộp" },
  { statement: "income_statement", itemCode: "isa11", label: "Lợi nhuận từ hoạt động kinh doanh" },
  PARENT_PROFIT,
  ...BALANCE_AND_CASH,
];

export const STATEMENT_ROWS: Readonly<Record<CompanyType, readonly StatementRowSpec[]>> = {
  normal: NORMAL_ROWS,
  securities: NORMAL_ROWS,
  insurance: [
    { statement: "income_statement", itemCode: "isi64", label: "Doanh thu thuần hoạt động kinh doanh bảo hiểm" },
    { statement: "income_statement", itemCode: "isi87", label: "Lợi nhuận gộp hoạt động kinh doanh bảo hiểm" },
    { statement: "income_statement", itemCode: "isi97", label: "Lợi nhuận thuần hoạt động kinh doanh bảo hiểm" },
    PARENT_PROFIT,
    ...BALANCE_AND_CASH,
  ],
  bank: [
    { statement: "income_statement", itemCode: "isb27", label: "Thu nhập lãi thuần" },
    { statement: "income_statement", itemCode: "isb38", label: "Tổng thu nhập hoạt động" },
    { statement: "income_statement", itemCode: "isb41", label: "Trích lập dự phòng rủi ro tín dụng" },
    PARENT_PROFIT,
    { statement: "balance_sheet", itemCode: "bsa53", label: "Tổng cộng tài sản" },
    { statement: "balance_sheet", itemCode: "bsb103", label: "Cho vay khách hàng" },
    { statement: "balance_sheet", itemCode: "bsb113", label: "Tiền gửi của khách hàng" },
    { statement: "balance_sheet", itemCode: "bsa78", label: "Vốn chủ sở hữu" },
  ],
};

export function isCompanyType(value: string): value is CompanyType {
  return Object.hasOwn(STATEMENT_ROWS, value);
}
