import type {
  InternationalAccountDetail,
  Order,
  OrderSide,
  QuoteWithFreshness,
  TradingInfo,
  UsFeeRuleParams,
  UsRuleParams,
} from "@gemtrade/contracts";
import {
  BPS_DENOMINATOR,
  ceilBps,
  estimateUsBuyHold,
  internationalPolicy,
  type OrderCheckResult,
  type TradableInstrument,
  usSecFee,
  usSellFee,
} from "@gemtrade/trading-core";
import { useCallback, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type MouseEvent } from "react";
import { ApiError } from "../../api/client";
import { messageForError, messageForProblemCode } from "../../auth/error-messages";
import { formatMoney } from "../../format/money";
import { displaySymbolRoot } from "../../international/exchange-label";
import { OFFLINE_ORDER_HINT, useOnline } from "../../pwa/use-online";
import {
  createTicketIdentity,
  identityForAttempt,
  ticketKeyFor,
  type TicketIdentity,
} from "../order-ticket";
import { useInitialSide } from "../initial-side";
import { usePlaceOrder } from "../use-trading";
import { parsePriceInput, parseQuantityInput } from "../vi-number-input";

export interface UsOrderFormProperties {
  readonly accountId: string;
  readonly symbol: string;
  readonly info: TradingInfo;
  readonly detail: InternationalAccountDetail;
  readonly quote: QuoteWithFreshness | undefined;
  readonly onPlaced?: (order: Order) => void;
}

type UsOrderType = "LO" | "MKT";

const US_ORDER_TYPES: readonly UsOrderType[] = ["LO", "MKT"];
const US_DEFAULT_MIN_PRICE = 100;
const US_DEFAULT_MKT_HOLD_BPS = 500;
const US_DEFAULT_SETTLEMENT_DAYS = 1;
const US_DEFAULT_MKT_SLIPPAGE_BPS = 10;
const US_DEFAULT_MAX_BAR_VOLUME_BPS = 1000;
const US_DEFAULT_IEX_VOLUME_FACTOR = 31;
const US_DEFAULT_INITIAL_CASH = 10_000_000;

interface UsEstimate {
  readonly value: number;
  readonly fee: number;
  readonly secFee: number;
  readonly total: number;
}

function buildUsRuleParams(info: TradingInfo): UsRuleParams {
  return {
    lotSize: info.lotSize,
    tickSizes: info.tickSizes,
    minTradablePrice: info.us?.minTradablePrice ?? US_DEFAULT_MIN_PRICE,
    settlementDays: US_DEFAULT_SETTLEMENT_DAYS,
    mktHoldBps: info.us?.mktHoldBps ?? US_DEFAULT_MKT_HOLD_BPS,
    mktSlippageBps: US_DEFAULT_MKT_SLIPPAGE_BPS,
    maxBarVolumeBps: US_DEFAULT_MAX_BAR_VOLUME_BPS,
    iexVolumeFactor: US_DEFAULT_IEX_VOLUME_FACTOR,
    initialCashUsdCents: US_DEFAULT_INITIAL_CASH,
  };
}

function buildUsFeeParams(info: TradingInfo): UsFeeRuleParams {
  return {
    buyFeeBps: info.fees?.tradeFeeBps ?? 0,
    sellFeeBps: info.fees?.sellTaxBps ?? 0,
    secFeeSellPerMillion: info.us?.secFeeSellPerMillion ?? 0,
  };
}

function resolveReferencePrice(info: TradingInfo, quote: QuoteWithFreshness | undefined): number {
  if (quote && quote.px > 0) return quote.px;
  return info.us?.refPrice ?? info.limits?.ref ?? 0;
}

function mapCheckResultToError(
  result: Extract<OrderCheckResult, { readonly ok: false }>,
  orderType: UsOrderType,
  minTradablePrice: number,
): string {
  if (result.code === "ORDER_PRICE_OUT_OF_BAND") {
    return orderType === "MKT"
      ? (messageForProblemCode("ORDER_PRICE_LOST") ?? result.detail)
      : `Giá tối thiểu là ${formatMoney(minTradablePrice, "USD")}.`;
  }
  return messageForProblemCode(result.code) ?? result.detail;
}

function effectiveEstimatePrice(input: {
  readonly side: OrderSide;
  readonly orderType: UsOrderType;
  readonly price: number | null;
  readonly referencePrice: number;
  readonly mktHoldBps: number;
}): number | null {
  if (input.orderType === "LO") return input.price;
  if (input.referencePrice <= 0) return null;
  return input.side === "buy" ? ceilBps(input.referencePrice, BPS_DENOMINATOR + input.mktHoldBps) : input.referencePrice;
}

interface UsEstimateInput {
  readonly side: OrderSide;
  readonly orderType: UsOrderType;
  readonly quantity: number;
  readonly price: number | null;
  readonly referencePrice: number;
  readonly usRules: UsRuleParams;
  readonly usFees: UsFeeRuleParams;
}

/** A typed order whose amounts pass a safe integer has no estimate (D3); submit rejects it. */
function estimateUsOrder(input: UsEstimateInput): UsEstimate | null {
  try {
    return computeUsEstimate(input);
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

function computeUsEstimate(input: UsEstimateInput): UsEstimate | null {
  const { side, orderType, quantity, price, referencePrice, usRules, usFees } = input;
  if (quantity <= 0 || quantity % usRules.lotSize !== 0) return null;
  const effectivePrice = effectiveEstimatePrice({
    side,
    orderType,
    price,
    referencePrice,
    mktHoldBps: usRules.mktHoldBps,
  });
  if (effectivePrice === null || effectivePrice <= 0) return null;

  const value = quantity * effectivePrice;
  if (side === "buy") {
    const total = estimateUsBuyHold({ quantity, price: effectivePrice, lotSize: usRules.lotSize, fees: usFees });
    return { value, fee: total - value, secFee: 0, total };
  }
  const fee = usSellFee(value, usFees);
  const secFee = usSecFee(value, usFees);
  return { value, fee, secFee, total: value - fee - secFee };
}

function UsSideSelector({ side, onSelect }: { readonly side: OrderSide; readonly onSelect: (next: OrderSide) => void }) {
  const handleClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      const next = event.currentTarget.dataset["side"] as OrderSide | undefined;
      if (next) onSelect(next);
    },
    [onSelect],
  );
  return (
    <div className="grid grid-cols-2 gap-1.5">
      {(["buy", "sell"] as const).map((option) => {
        const active = side === option;
        const tone = option === "buy" ? "bg-buy text-white" : "bg-sell text-white";
        return (
          <button
            key={option}
            type="button"
            data-side={option}
            aria-pressed={active}
            onClick={handleClick}
            className={`rounded-md py-1.5 text-sm font-medium ${active ? tone : "border text-muted-foreground"}`}
          >
            {option === "buy" ? "Mua" : "Bán"}
          </button>
        );
      })}
    </div>
  );
}

function UsOrderTypeSelector({
  orderType,
  onSelect,
}: {
  readonly orderType: UsOrderType;
  readonly onSelect: (next: UsOrderType) => void;
}) {
  const handleClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      const next = event.currentTarget.dataset["type"] as UsOrderType | undefined;
      if (next) onSelect(next);
    },
    [onSelect],
  );
  return (
    <div className="flex flex-wrap gap-1.5">
      {US_ORDER_TYPES.map((option) => (
        <button
          key={option}
          type="button"
          data-type={option}
          aria-pressed={orderType === option}
          onClick={handleClick}
          className={`rounded-md border px-2.5 py-1 text-xs font-medium ${orderType === option ? "border-primary bg-primary/10" : "text-muted-foreground"}`}
        >
          {option === "MKT" ? "Thị trường" : option}
        </button>
      ))}
    </div>
  );
}

function UsOrderInputs({
  orderType,
  quantityText,
  priceText,
  onQuantityChange,
  onPriceChange,
}: {
  readonly orderType: UsOrderType;
  readonly quantityText: string;
  readonly priceText: string;
  readonly onQuantityChange: (event: ChangeEvent<HTMLInputElement>) => void;
  readonly onPriceChange: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <>
      <label className="flex flex-col gap-1 text-xs">
        <span className="text-muted-foreground">Khối lượng</span>
        <input
          type="text"
          inputMode="numeric"
          value={quantityText}
          onChange={onQuantityChange}
          className="rounded-md border bg-background px-2.5 py-1.5 text-sm"
        />
      </label>
      {orderType === "LO" && (
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">Giá (USD)</span>
          <input
            type="text"
            inputMode="decimal"
            value={priceText}
            onChange={onPriceChange}
            placeholder="338,65"
            className="rounded-md border bg-background px-2.5 py-1.5 text-sm"
          />
        </label>
      )}
    </>
  );
}

function UsEstimateBox({ estimate, side }: { readonly estimate: UsEstimate | null; readonly side: OrderSide }) {
  if (!estimate) return null;
  const totalLabel = side === "buy" ? "Tổng phong tỏa" : "Tiền nhận ước tính";
  return (
    <dl className="grid grid-cols-2 gap-1 rounded-md border p-2.5 text-xs">
      <dt className="text-muted-foreground">Giá trị</dt>
      <dd className="text-right font-medium">{formatMoney(estimate.value, "USD")}</dd>
      <dt className="text-muted-foreground">Phí ước tính</dt>
      <dd className="text-right">{formatMoney(estimate.fee, "USD")}</dd>
      {side === "sell" && (
        <>
          <dt className="text-muted-foreground">Phí SEC</dt>
          <dd className="text-right">{formatMoney(estimate.secFee, "USD")}</dd>
        </>
      )}
      <dt className="font-medium">{totalLabel}</dt>
      <dd className="text-right font-semibold">{formatMoney(estimate.total, "USD")}</dd>
    </dl>
  );
}

function validateUsDraft(input: {
  readonly info: TradingInfo;
  readonly side: OrderSide;
  readonly orderType: UsOrderType;
  readonly quantity: number;
  readonly price: number | null;
  readonly referencePrice: number;
  readonly usRules: UsRuleParams;
  readonly usFees: UsFeeRuleParams;
  readonly usdAvailable: number;
  readonly positionAvailable: number;
}): string | null {
  if (input.quantity <= 0) return "Khối lượng phải lớn hơn 0.";
  if (input.orderType === "LO" && input.price === null) return "Vui lòng nhập giá hợp lệ.";
  const instrument: TradableInstrument = {
    symbol: input.info.contractSymbol,
    kind: input.info.kind,
    exchange: input.info.exchange as TradableInstrument["exchange"],
    status: input.info.status,
  };
  const result = internationalPolicy.checkOrder({
    instrument,
    phase: input.info.phase,
    draft: { side: input.side, type: input.orderType, quantity: input.quantity, limitPrice: input.price },
    limits: { ref: input.referencePrice },
    rules: { us: input.usRules, usFees: input.usFees },
    balances: { cashAvailable: input.usdAvailable, positionAvailable: input.positionAvailable },
  });
  return result.ok ? null : mapCheckResultToError(result, input.orderType, input.usRules.minTradablePrice);
}

function buildUsOrderBody(input: {
  readonly clientOrderId: string;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly orderType: UsOrderType;
  readonly quantity: number;
  readonly price: number | null;
}) {
  return {
    clientOrderId: input.clientOrderId,
    symbol: input.symbol,
    side: input.side,
    type: input.orderType,
    quantity: input.quantity,
    ...(input.orderType === "LO" && input.price !== null ? { limitPrice: input.price } : {}),
  };
}

interface UsSubmitInput {
  readonly accountId: string;
  readonly symbol: string;
  readonly info: TradingInfo;
  readonly side: OrderSide;
  readonly orderType: UsOrderType;
  readonly quantity: number;
  readonly price: number | null;
  readonly referencePrice: number;
  readonly usRules: UsRuleParams;
  readonly usFees: UsFeeRuleParams;
  readonly usdAvailable: number;
  readonly positionAvailable: number;
  readonly onPlaced?: (order: Order) => void;
  readonly setErrorMessage: (message: string | null) => void;
}

function useUsOrderSubmit(input: UsSubmitInput) {
  const { accountId, symbol, side, orderType, quantity, price, onPlaced, setErrorMessage } = input;
  const placeOrder = usePlaceOrder(accountId);
  const identityReference = useRef<TicketIdentity>(createTicketIdentity());

  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const validationError = validateUsDraft(input);
      if (validationError !== null) {
        setErrorMessage(validationError);
        return;
      }
      setErrorMessage(null);
      const ticketKey = ticketKeyFor({ symbol, ticket: { side, type: orderType, quantity, price } });
      const identity = identityForAttempt(identityReference.current, ticketKey);
      identityReference.current = identity;

      placeOrder.mutate(buildUsOrderBody({ clientOrderId: identity.clientOrderId, symbol, side, orderType, quantity, price }), {
        onSuccess: (order) => {
          identityReference.current = createTicketIdentity(ticketKey);
          onPlaced?.(order);
        },
        onError: (error) => {
          if (error instanceof ApiError && error.code === "ORDER_IDEMPOTENCY_KEY_REUSED") {
            identityReference.current = createTicketIdentity(ticketKey);
          }
          setErrorMessage(messageForError(error));
        },
      });
    },
    [input, onPlaced, orderType, placeOrder, price, quantity, setErrorMessage, side, symbol],
  );

  return { handleSubmit, isPending: placeOrder.isPending };
}

function useUsOrderFormState(properties: UsOrderFormProperties) {
  const { accountId, symbol, info, detail, quote, onPlaced } = properties;
  const initialSide = useInitialSide();
  const [side, setSide] = useState<OrderSide>(initialSide);
  const [orderType, setOrderType] = useState<UsOrderType>("LO");
  const [quantityText, setQuantityText] = useState(String(info.lotSize));
  const [priceText, setPriceText] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const usRules = useMemo(() => buildUsRuleParams(info), [info]);
  const usFees = useMemo(() => buildUsFeeParams(info), [info]);
  const referencePrice = resolveReferencePrice(info, quote);
  const usdAvailable = detail.wallets.find((wallet) => wallet.currency === "USD")?.available ?? 0;
  const positionAvailable = detail.positions.find((pos) => pos.symbol === symbol)?.available ?? 0;

  const quantity = parseQuantityInput(quantityText) ?? 0;
  const price = orderType === "LO" ? parsePriceInput(priceText, info.priceScale) : null;
  const estimate = useMemo(
    () => estimateUsOrder({ side, orderType, quantity, price, referencePrice, usRules, usFees }),
    [side, orderType, quantity, price, referencePrice, usRules, usFees],
  );

  const handleQuantityChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setQuantityText(event.target.value);
    setErrorMessage(null);
  }, []);
  const handlePriceChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setPriceText(event.target.value);
    setErrorMessage(null);
  }, []);

  const { handleSubmit, isPending } = useUsOrderSubmit({
    accountId, symbol, info, side, orderType, quantity, price, referencePrice,
    usRules, usFees, usdAvailable, positionAvailable, onPlaced, setErrorMessage,
  });

  return {
    side, setSide, orderType, setOrderType, quantityText, priceText, estimate, errorMessage,
    usdAvailable, isPending, handleQuantityChange, handlePriceChange, handleSubmit,
  };
}

export function UsOrderForm(properties: UsOrderFormProperties) {
  const { symbol, info, detail, quote } = properties;
  const isOnline = useOnline();
  const state = useUsOrderFormState(properties);
  const isPriceLost = quote?.freshness?.class === "lost";
  const submitDisabled = state.isPending || detail.marketStatus === "degraded" || isPriceLost || !isOnline;

  return (
    <form onSubmit={state.handleSubmit} className="flex flex-col gap-3 panel p-4">
      <div className="flex items-center justify-between">
        <span className="text-sm font-semibold">{displaySymbolRoot(symbol)}</span>
        <span className="text-xs text-muted-foreground">
          {info.exchange} · Khả dụng: {formatMoney(state.usdAvailable, "USD")}
        </span>
      </div>
      <UsSideSelector side={state.side} onSelect={state.setSide} />
      <UsOrderTypeSelector orderType={state.orderType} onSelect={state.setOrderType} />
      <UsOrderInputs
        orderType={state.orderType}
        quantityText={state.quantityText}
        priceText={state.priceText}
        onQuantityChange={state.handleQuantityChange}
        onPriceChange={state.handlePriceChange}
      />
      <UsEstimateBox estimate={state.estimate} side={state.side} />
      {state.errorMessage && <p role="alert" className="text-xs text-destructive">{state.errorMessage}</p>}
      {isPriceLost && <p className="text-xs text-destructive">Mất dữ liệu giá — không thể đặt lệnh.</p>}
      {!isOnline && <p className="text-xs text-destructive">{OFFLINE_ORDER_HINT}</p>}
      <button
        type="submit"
        disabled={submitDisabled}
        className={`rounded-md py-2.5 text-sm font-semibold text-white disabled:opacity-50 ${state.side === "buy" ? "bg-buy" : "bg-sell"}`}
      >
        Đặt lệnh
      </button>
    </form>
  );
}
