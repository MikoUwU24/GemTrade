import type {
  ConditionalOrder,
  ConditionalLeg,
  ConditionalOrderCreateBody,
  ConditionalOrderType,
  Order,
  OrderExits,
  OrderSide,
  TradingInfo,
} from "@gemtrade/contracts";
import { checkConditionalLegs, type ConditionalKind } from "@gemtrade/trading-core";
import { ApiError } from "../api/client";
import { messageForError, messageForProblemCode } from "../auth/error-messages";
import { formatNumber } from "../lib/format-number";
import { parsePriceInput, parseQuantityInput } from "./vi-number-input";

/** What the user typed for one exit leg; prices stay text until submit (vi-VN input). */
export interface ExitLegDraft {
  readonly enabled: boolean;
  readonly triggerText: string;
  readonly orderType: ConditionalOrderType;
  readonly limitText: string;
}

export interface ExitsDraft {
  readonly stopLoss: ExitLegDraft;
  readonly takeProfit: ExitLegDraft;
}

export const EMPTY_EXIT_LEG: ExitLegDraft = { enabled: false, triggerText: "", orderType: "MKT", limitText: "" };
export const EMPTY_EXITS: ExitsDraft = { stopLoss: EMPTY_EXIT_LEG, takeProfit: EMPTY_EXIT_LEG };

export const CONDITIONAL_KIND_LABELS: Readonly<Record<ConditionalKind, string>> = {
  stop_loss: "Cắt lỗ",
  take_profit: "Chốt lời",
};

type PriceInfo = Pick<TradingInfo, "priceScale" | "tickSizes">;
type BuildResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly errors: readonly string[] };

const NO_LEG_MESSAGE = "Nhập ít nhất một giá cắt lỗ hoặc chốt lời.";
const QUANTITY_MESSAGE = "Khối lượng không hợp lệ.";
const OCO_ORDER_BY_SIDE: Readonly<Record<OrderSide, string>> = {
  buy: "Giá cắt lỗ phải cao hơn giá chốt lời.",
  sell: messageForProblemCode("CONDITIONAL_OCO_ORDER") ?? "Giá cắt lỗ phải thấp hơn giá chốt lời.",
};

/** Maps conditional submit/reprice API errors, using the side-specific OCO ordering rule. */
export function conditionalSubmitErrorMessage(error: unknown, side: OrderSide): string {
  if (error instanceof ApiError && error.code === "CONDITIONAL_OCO_ORDER") {
    return OCO_ORDER_BY_SIDE[side];
  }
  return messageForError(error);
}

function parseLeg(kind: ConditionalKind, draft: ExitLegDraft, info: PriceInfo): BuildResult<ConditionalLeg> {
  const label = CONDITIONAL_KIND_LABELS[kind].toLowerCase();
  const triggerPrice = parsePriceInput(draft.triggerText, info.priceScale);
  if (triggerPrice === null) return { ok: false, errors: [`Giá kích hoạt ${label} không hợp lệ.`] };
  if (draft.orderType === "MKT") return { ok: true, value: { triggerPrice, orderType: "MKT" } };
  const limitPrice = parsePriceInput(draft.limitText, info.priceScale);
  if (limitPrice === null) return { ok: false, errors: [`Giá đặt lệnh ${label} không hợp lệ.`] };
  return { ok: true, value: { triggerPrice, orderType: "LO", limitPrice } };
}

/** Parses the enabled legs and runs the shared trading-core tick/OCO rules before any request. */
export function buildExits(draft: ExitsDraft, info: PriceInfo, side: OrderSide): BuildResult<OrderExits> {
  const entries = (
    [
      ["stop_loss", draft.stopLoss],
      ["take_profit", draft.takeProfit],
    ] as const
  ).filter(([, leg]) => leg.enabled);
  if (entries.length === 0) return { ok: false, errors: [NO_LEG_MESSAGE] };
  const parsed = entries.map(([kind, leg]) => ({ kind, result: parseLeg(kind, leg, info) }));
  const errors = parsed.flatMap(({ result }) => (result.ok ? [] : result.errors));
  if (errors.length > 0) return { ok: false, errors };
  const legs = parsed.flatMap(({ kind, result }) => (result.ok ? [{ kind, leg: result.value }] : []));
  const check = checkConditionalLegs({
    legs: legs.map(({ kind, leg }) => ({ kind, triggerPrice: leg.triggerPrice, limitPrice: leg.limitPrice ?? null })),
    tickTable: info.tickSizes,
    side,
  });
  if (!check.ok) {
    const message = check.code === "CONDITIONAL_OCO_ORDER" ? OCO_ORDER_BY_SIDE[side] : (messageForProblemCode(check.code) ?? check.detail);
    return { ok: false, errors: [message] };
  }
  const exits: { stopLoss?: ConditionalLeg; takeProfit?: ConditionalLeg } = {};
  for (const { kind, leg } of legs) {
    if (kind === "stop_loss") exits.stopLoss = leg;
    else exits.takeProfit = leg;
  }
  return { ok: true, value: exits };
}

function quantityErrors(quantity: number | null, lotSize: number): readonly string[] {
  if (quantity === null) return [QUANTITY_MESSAGE];
  return quantity % lotSize === 0 ? [] : [`Khối lượng phải là bội số của ${formatNumber(lotSize)}.`];
}

export function buildConditionalBody(input: {
  readonly clientRequestId: string;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly quantityText: string;
  readonly exits: ExitsDraft;
  readonly info: PriceInfo & Pick<TradingInfo, "lotSize">;
}): BuildResult<ConditionalOrderCreateBody> {
  const quantity = parseQuantityInput(input.quantityText);
  const exits = buildExits(input.exits, input.info, input.side);
  const errors = [...quantityErrors(quantity, input.info.lotSize), ...(exits.ok ? [] : exits.errors)];
  if (quantity === null || errors.length > 0 || !exits.ok) return { ok: false, errors };
  return { ok: true, value: { clientRequestId: input.clientRequestId, symbol: input.symbol, quantity, ...exits.value } };
}

const STATUS_LABELS: Readonly<Record<ConditionalOrder["status"], string>> = {
  active: "Đang chờ",
  triggered: "Đã kích hoạt",
  rejected: "Bị từ chối",
  cancelled: "Đã hủy",
  expired: "Hết hạn",
};

/** Row status; an exit whose parent order has filled nothing yet waits on that parent (R3). */
export function conditionalStatusLabel(
  order: Pick<ConditionalOrder, "status" | "parentOrderId" | "rejectCode">,
  orders: readonly Pick<Order, "id" | "filledQuantity" | "side">[],
): string {
  if (order.status === "active" && order.parentOrderId !== null) {
    const parent = orders.find((candidate) => candidate.id === order.parentOrderId);
    if (parent?.filledQuantity === 0) return parent.side === "buy" ? "Chờ lệnh mua khớp" : "Chờ lệnh bán khớp";
  }
  if (order.status === "rejected" && order.rejectCode !== null) {
    const reason = messageForProblemCode(order.rejectCode);
    return reason === null ? STATUS_LABELS.rejected : `${STATUS_LABELS.rejected}: ${reason}`;
  }
  return STATUS_LABELS[order.status];
}

/** Siblings of an OCO pair share one group id; show them as one "OCO" kind. */
export function conditionalKindLabel(
  order: Pick<ConditionalOrder, "kind" | "ocoGroupId">,
): string {
  return order.ocoGroupId === null ? CONDITIONAL_KIND_LABELS[order.kind] : `OCO · ${CONDITIONAL_KIND_LABELS[order.kind]}`;
}

export function formatIsoDateVn(isoDate: string): string {
  const [year, month, day] = isoDate.split("-");
  return `${day ?? ""}/${month ?? ""}/${year ?? ""}`;
}
