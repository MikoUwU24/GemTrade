const VI_NUMBER = new Intl.NumberFormat("vi-VN");

export interface CorporateActionTitleInput {
  readonly symbol: string;
  readonly kind: string;
  readonly cash_per_share: number | null;
  readonly ratio_numerator: number | null;
  readonly ratio_denominator: number | null;
}

/** "cổ tức 1.000 đ/cp", "thưởng cổ phiếu 1:10", "cổ tức cổ phiếu 1:10" (vi-VN numbers). */
export function corporateActionLabel(action: CorporateActionTitleInput): string {
  if (action.kind === "cash_dividend" && action.cash_per_share !== null) {
    return `cổ tức ${VI_NUMBER.format(action.cash_per_share)} đ/cp`;
  }
  const ratio = `${String(action.ratio_numerator ?? "")}:${String(action.ratio_denominator ?? "")}`;
  return action.kind === "bonus_shares" ? `thưởng cổ phiếu ${ratio}` : `cổ tức cổ phiếu ${ratio}`;
}

/** Calendar and reminder title for an ex-date (F-24): "FPT giao dịch không hưởng quyền cổ tức 1.000 đ/cp". */
export function exDateTitle(action: CorporateActionTitleInput): string {
  return `${action.symbol} giao dịch không hưởng quyền ${corporateActionLabel(action)}`;
}

export function cwLastTradingTitle(symbol: string): string {
  return `${symbol} giao dịch cuối cùng`;
}
