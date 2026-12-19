import type { OrderSide, TradingInfo } from "@gemtrade/contracts";
import { BPS_DENOMINATOR, ceilBps, isOnTick, notionalMinorUnits, tickSizeAt } from "@gemtrade/trading-core";
import type { InternationalOrderType } from "./order-form-parts";

export type EuJpTradingInfo = NonNullable<TradingInfo["international"]>;

export interface EuJpEstimate {
  readonly value: number;
  readonly fee: number;
  readonly tax: number;
  readonly total: number;
}

export interface EuJpDraft {
  readonly side: OrderSide;
  readonly orderType: InternationalOrderType;
  readonly quantity: number;
  readonly price: number | null;
}

/** LO prices at its limit; a TSE market buy holds at the ceiling, an EU one at ref + mktHoldBps (D9). */
function estimatePrice(draft: EuJpDraft, market: EuJpTradingInfo): number | null {
  if (draft.orderType === "LO") return draft.price;
  const reference = market.refPrice;
  if (reference === null) return null;
  if (draft.side === "sell") return reference;
  return market.band?.ceiling ?? ceilBps(reference, BPS_DENOMINATOR + market.mktHoldBps);
}

function computeEstimate(draft: EuJpDraft, input: { readonly market: EuJpTradingInfo; readonly lotSize: number }): EuJpEstimate | null {
  const { market, lotSize } = input;
  if (draft.quantity <= 0 || draft.quantity % lotSize !== 0) return null;
  const price = estimatePrice(draft, market);
  if (price === null || price <= 0) return null;
  const rounding = draft.side === "buy" ? "up" : "down";
  const value = notionalMinorUnits({ quantity: draft.quantity, price, divisor: market.priceDivisor, rounding });
  if (draft.side === "sell") {
    const fee = ceilBps(value, market.sellFeeBps);
    return { value, fee, tax: 0, total: value - fee };
  }
  const fee = ceilBps(value, market.buyFeeBps);
  const tax = ceilBps(value, market.buyTaxBps);
  return { value, fee, tax, total: value + fee + tax };
}

/**
 * Cost, fee and tax in the wallet's minor unit (pence, yen) as the server books them (D3, E3). The
 * server holds per lot, so a multi-lot buy may hold a few minor units more than this total.
 */
export function estimateEuJpOrder(draft: EuJpDraft, input: { readonly market: EuJpTradingInfo; readonly lotSize: number }): EuJpEstimate | null {
  try {
    return computeEstimate(draft, input);
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

function checkPrice(draft: EuJpDraft, info: TradingInfo, formatPrice: (price: number) => string): string | null {
  if (draft.orderType !== "LO") return null;
  if (draft.price === null) return "Vui lòng nhập giá hợp lệ.";
  if (!isOnTick(draft.price, info.tickSizes)) {
    return `Giá phải theo bước giá ${formatPrice(tickSizeAt(draft.price, info.tickSizes))}.`;
  }
  const band = info.international?.band;
  if (band && (draft.price > band.ceiling || draft.price < band.floor)) {
    return `Giá phải nằm trong biên độ ${formatPrice(band.floor)} – ${formatPrice(band.ceiling)}.`;
  }
  return null;
}

/** Client-side checks with the same codes' wording as the server; the server stays authoritative. */
export function validateEuJpDraft(
  draft: EuJpDraft,
  input: {
    readonly info: TradingInfo;
    readonly estimate: EuJpEstimate | null;
    readonly cashAvailable: number;
    readonly positionAvailable: number;
    readonly formatPrice: (price: number) => string;
  },
): string | null {
  const { info, estimate } = input;
  if (draft.quantity <= 0) return "Khối lượng phải lớn hơn 0.";
  if (draft.quantity % info.lotSize !== 0) return `Khối lượng phải là bội số của ${String(info.lotSize)}.`;
  const priceError = checkPrice(draft, info, input.formatPrice);
  if (priceError !== null) return priceError;
  if (draft.side === "sell") {
    return draft.quantity > input.positionAvailable ? "Không đủ cổ phiếu khả dụng để bán." : null;
  }
  if (estimate === null) return "Không ước tính được giá trị lệnh.";
  return estimate.total > input.cashAvailable ? "Số dư ví không đủ để đặt lệnh." : null;
}
