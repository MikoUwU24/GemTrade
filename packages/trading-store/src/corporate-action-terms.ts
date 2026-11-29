// The DB CHECKs already forbid these nulls; throwing keeps an impossible row from
// crediting zero while still being marked applied.
export function requireCashPerShare(action: {
  readonly id: number;
  readonly cash_per_share: number | null;
}): number {
  if (action.cash_per_share === null) {
    throw new Error(`Cash dividend action ${String(action.id)} is missing cash_per_share`);
  }
  return action.cash_per_share;
}

export function requireRatio(action: {
  readonly id: number;
  readonly ratio_numerator: number | null;
  readonly ratio_denominator: number | null;
}): { readonly numerator: number; readonly denominator: number } {
  if (action.ratio_numerator === null || action.ratio_denominator === null) {
    throw new Error(
      `Stock action ${String(action.id)} is missing ratio_numerator/ratio_denominator`,
    );
  }
  return { numerator: action.ratio_numerator, denominator: action.ratio_denominator };
}
