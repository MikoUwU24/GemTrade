import type { OrderSide, OrderType, Position, TradingInfo } from "@gemtrade/contracts";
import {
  estimateBuyHold,
  futuresFee,
  futuresNotional,
  futuresTax,
  initialMargin,
  isOnTick,
  isWithinLimits,
  phaseRejection,
  sellTax,
  tickSizeAt,
  tradeFee,
} from "@gemtrade/trading-core";
import { createScaledPriceFormatter, formatNumber } from "../lib/format-number";

export interface OrderTicket {
  readonly side: OrderSide;
  readonly type: OrderType;
  readonly quantity: number;
  readonly price: number | null;
}

export interface TicketContext {
  readonly info: TradingInfo;
  readonly cashAvailable: number;
  readonly position: Position | undefined;
}

export interface TicketEstimate {
  readonly value: number;
  readonly fee: number;
  readonly tax: number;
  readonly total: number;
}

export interface TicketIdentity {
  readonly clientOrderId: string;
  readonly ticketKey: string;
}

function formatVnDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-");
  return `${day}/${month}/${year}`;
}

/** Identifies what a clientOrderId was minted for; any change (symbol included) needs a new id. */
export function ticketKeyFor(input: { readonly symbol: string; readonly ticket: OrderTicket }): string {
  const { symbol, ticket } = input;
  return `${symbol}|${ticket.side}|${ticket.type}|${ticket.quantity}|${ticket.price ?? "MKT"}`;
}

/** A fresh id: the first attempt, after a success, or after the server refused the key (409). */
export function createTicketIdentity(ticketKey = ""): TicketIdentity {
  return { clientOrderId: crypto.randomUUID(), ticketKey };
}

/** A retry of the same ticket keeps its id so the server deduplicates it (S5 Ruling 5). */
export function identityForAttempt(previous: TicketIdentity, ticketKey: string): TicketIdentity {
  if (previous.ticketKey === "" || previous.ticketKey === ticketKey) {
    return { clientOrderId: previous.clientOrderId, ticketKey };
  }
  return createTicketIdentity(ticketKey);
}

export function resolvedContractLabel(info: TradingInfo): string | null {
  return info.symbol !== info.contractSymbol ? `${info.symbol} → ${info.contractSymbol}` : null;
}

function effectivePrice(ticket: OrderTicket, info: TradingInfo): number | null {
  if (ticket.type === "LO") return ticket.price;
  if (!info.limits) return null;
  if (ticket.side === "buy" || info.futures !== null) return info.limits.ceil;
  return info.limits.floor;
}

export function estimateTicket(ticket: OrderTicket, context: TicketContext): TicketEstimate | null {
  const { info } = context;
  if (ticket.quantity <= 0) return null;
  const price = effectivePrice(ticket, info);
  if (price === null || price <= 0) return null;

  if (info.futures !== null) {
    const futuresRules = {
      lotSize: info.lotSize,
      tickSizes: [],
      bandBps: 0,
      feePerContract: info.futures.feePerContract,
      taxBps: info.futures.taxBps,
      initialMarginBps: info.futures.initialMarginBps,
    };
    const value = futuresNotional({
      quantity: ticket.quantity,
      price,
      vndPerPriceUnit: info.futures.vndPerPriceUnit,
    });
    const fee = futuresFee({ quantity: ticket.quantity, rules: futuresRules });
    const tax = futuresTax({ notional: value, rules: futuresRules });
    const total = initialMargin({ notional: value, rules: futuresRules });
    return { value, fee, tax, total };
  }

  if (!info.fees || ticket.quantity % info.lotSize !== 0) return null;
  const value = ticket.quantity * price;
  if (ticket.side === "buy") {
    const total = estimateBuyHold({
      quantity: ticket.quantity,
      price,
      lotSize: info.lotSize,
      fees: info.fees,
    });
    return { value, fee: total - value, tax: 0, total };
  }
  const fee = tradeFee(value, info.fees);
  const tax = sellTax(value, info.fees);
  return { value, fee, tax, total: value - fee - tax };
}

export function formatPendingT2Message(position: Position): string | null {
  if (position.pending <= 0 || position.pendingLots.length === 0) return null;
  const earliest = position.pendingLots
    .map((lot) => lot.availableOn)
    .toSorted()[0]!;
  return `Chưa đủ cổ phiếu khả dụng: ${formatNumber(position.pending)} cổ phiếu mua chờ về (T+2), khả dụng từ ${formatVnDate(earliest)}.`;
}

function validatePriceAndBand(
  ticket: OrderTicket,
  info: TradingInfo,
  formatPrice: (price: number) => string,
): string[] {
  const errors: string[] = [];
  if (ticket.type !== "LO") return errors;
  if (ticket.price === null || ticket.price <= 0) {
    errors.push("Vui lòng nhập giá hợp lệ.");
    return errors;
  }
  const tick = tickSizeAt(ticket.price, info.tickSizes);
  if (!isOnTick(ticket.price, info.tickSizes)) {
    const lower = Math.floor(ticket.price / tick) * tick;
    const upper = lower + tick;
    errors.push(
      `Giá phải theo bước ${formatPrice(tick)} đ (ví dụ ${formatPrice(lower)} hoặc ${formatPrice(upper)}).`,
    );
  }
  if (info.limits && !isWithinLimits(ticket.price, info.limits)) {
    errors.push(
      `Giá phải nằm trong khoảng sàn ${formatPrice(info.limits.floor)} – trần ${formatPrice(info.limits.ceil)}.`,
    );
  }
  return errors;
}

function validateCashOrPosition(ticket: OrderTicket, context: TicketContext): string | null {
  if (ticket.side === "buy") {
    const estimate = estimateTicket(ticket, context);
    return estimate && estimate.total > context.cashAvailable
      ? `Không đủ tiền: cần ${formatNumber(estimate.total)} đ, khả dụng ${formatNumber(context.cashAvailable)} đ.`
      : null;
  }
  if (ticket.quantity <= 0) return null;
  const available = context.position?.available ?? 0;
  if (ticket.quantity <= available) return null;
  const t2 =
    context.position && ticket.quantity <= available + context.position.pending
      ? formatPendingT2Message(context.position)
      : null;
  return t2 ?? `Số lượng khả dụng chỉ còn ${formatNumber(available)}.`;
}

export function validateTicket(ticket: OrderTicket, context: TicketContext): readonly string[] {
  const { info } = context;
  if (!info.tradable) return ["Mã này hiện không giao dịch được."];
  const phaseError = phaseRejection(info.phase, ticket.type);
  if (phaseError === "ORDER_SESSION_CLOSED") return ["Thị trường hiện đang đóng cửa."];
  if (phaseError === "ORDER_TYPE_PHASE_MISMATCH") return ["Loại lệnh không hợp lệ trong phiên hiện tại."];

  const errors: string[] = [];
  if (ticket.quantity <= 0 || ticket.quantity % info.lotSize !== 0) {
    errors.push(`Khối lượng phải là bội số của ${formatNumber(info.lotSize)}.`);
  }

  const formatPrice = createScaledPriceFormatter(info.priceScale);
  errors.push(...validatePriceAndBand(ticket, info, formatPrice));
  if (info.futures !== null) return errors;

  const balanceError = validateCashOrPosition(ticket, context);
  if (balanceError) errors.push(balanceError);
  return errors;
}
