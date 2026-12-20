import type { InternationalAccountDetail, Order, OrderSide, QuoteWithFreshness, TradingInfo } from "@gemtrade/contracts";
import { INTERNATIONAL_MARKETS } from "@gemtrade/contracts";
import { useCallback, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { ApiError } from "../../api/client";
import { messageForError } from "../../auth/error-messages";
import { formatMoney } from "../../format/money";
import { displaySymbolRoot, exchangeDisplayName } from "../../international/exchange-label";
import { createScaledPriceFormatter } from "../../lib/format-number";
import { OFFLINE_ORDER_HINT, useOnline } from "../../pwa/use-online";
import { useInitialSide } from "../initial-side";
import { createTicketIdentity, identityForAttempt, ticketKeyFor, type TicketIdentity } from "../order-ticket";
import { usePlaceOrder } from "../use-trading";
import { parsePriceInput, parseQuantityInput } from "../vi-number-input";
import {
  type EuJpDraft,
  type EuJpEstimate,
  type EuJpTradingInfo,
  estimateEuJpOrder,
  validateEuJpDraft,
} from "./eu-jp-order-draft";
import { type InternationalOrderType, OrderTypeSelector, SideSelector } from "./order-form-parts";

export interface EuJpOrderFormProperties {
  readonly accountId: string;
  readonly symbol: string;
  readonly info: TradingInfo;
  readonly market: EuJpTradingInfo;
  readonly detail: InternationalAccountDetail;
  readonly quote: QuoteWithFreshness | undefined;
  readonly onPlaced?: (order: Order) => void;
}

type EuJpMarket = EuJpTradingInfo["market"];

/** LSE quotes pence and TSE yen; the price field names the unit the user types (D3). */
const PRICE_LABEL: Readonly<Record<EuJpMarket, string>> = {
  xetra: "Giá (€)",
  paris: "Giá (€)",
  lse: "Giá (GBX)",
  tse: "Giá (¥)",
};

/** An LSE line that trades in USD or EUR is typed in that currency, not in pence. */
function priceLabelOf({ market, currency }: Pick<EuJpTradingInfo, "market" | "currency">): string {
  return currency === INTERNATIONAL_MARKETS[market].currency ? PRICE_LABEL[market] : `Giá (${currency})`;
}

const TAX_LABEL: Readonly<Record<EuJpMarket, string>> = {
  xetra: "Thuế",
  paris: "Thuế FTT",
  lse: "Thuế tem",
  tse: "Thuế",
};

const PERCENT_FORMAT = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 });
const BPS_PER_PERCENT = 100;

function taxLine(market: EuJpTradingInfo): string {
  return `${TAX_LABEL[market.market]} ${PERCENT_FORMAT.format(market.buyTaxBps / BPS_PER_PERCENT)}%`;
}

function PriceInputs(props: {
  readonly priceLabel: string;
  readonly orderType: InternationalOrderType;
  readonly quantityText: string;
  readonly priceText: string;
  readonly onQuantityChange: (event: ChangeEvent<HTMLInputElement>) => void;
  readonly onPriceChange: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <>
      <label className="flex flex-col gap-1 text-xs">
        <span className="text-muted-foreground">Khối lượng</span>
        <input type="text" inputMode="numeric" value={props.quantityText} onChange={props.onQuantityChange} className="rounded-md border bg-background px-2.5 py-1.5 text-sm" />
      </label>
      {props.orderType === "LO" && (
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">{props.priceLabel}</span>
          <input type="text" inputMode="decimal" value={props.priceText} onChange={props.onPriceChange} className="rounded-md border bg-background px-2.5 py-1.5 text-sm" />
        </label>
      )}
    </>
  );
}

function EstimateBox(props: { readonly estimate: EuJpEstimate | null; readonly side: OrderSide; readonly market: EuJpTradingInfo }) {
  const { estimate, side, market } = props;
  if (!estimate) return null;
  const money = (amount: number) => formatMoney(amount, market.currency);
  return (
    <dl className="grid grid-cols-2 gap-1 rounded-md border p-2.5 text-xs">
      <dt className="text-muted-foreground">Giá trị</dt>
      <dd className="text-right font-medium">{money(estimate.value)}</dd>
      <dt className="text-muted-foreground">Phí</dt>
      <dd className="text-right">{money(estimate.fee)}</dd>
      {side === "buy" && market.buyTaxBps > 0 && (
        <>
          <dt className="text-muted-foreground">{taxLine(market)}</dt>
          <dd className="text-right">{money(estimate.tax)}</dd>
        </>
      )}
      <dt className="font-medium">{side === "buy" ? "Tổng phong tỏa" : "Tiền nhận ước tính"}</dt>
      <dd className="text-right font-semibold">{money(estimate.total)}</dd>
    </dl>
  );
}

function BandLine({ band, priceScale }: { readonly band: EuJpTradingInfo["band"]; readonly priceScale: number }) {
  if (band === null) return null;
  const format = createScaledPriceFormatter(priceScale);
  return <p className="text-xs text-muted-foreground">Trần {format(band.ceiling)} · Sàn {format(band.floor)}</p>;
}

interface SubmitInput {
  readonly accountId: string;
  readonly symbol: string;
  readonly draft: EuJpDraft;
  readonly validate: () => string | null;
  readonly onPlaced?: (order: Order) => void;
  readonly setErrorMessage: (message: string | null) => void;
}

function orderBody(clientOrderId: string, input: { readonly symbol: string; readonly draft: EuJpDraft }) {
  const { draft } = input;
  return {
    clientOrderId,
    symbol: input.symbol,
    side: draft.side,
    type: draft.orderType,
    quantity: draft.quantity,
    ...(draft.orderType === "LO" && draft.price !== null ? { limitPrice: draft.price } : {}),
  };
}

function useEuJpSubmit(input: SubmitInput) {
  const { accountId, symbol, draft, validate, onPlaced, setErrorMessage } = input;
  const placeOrder = usePlaceOrder(accountId);
  const identityReference = useRef<TicketIdentity>(createTicketIdentity());
  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const validationError = validate();
      setErrorMessage(validationError);
      if (validationError !== null) return;
      const ticketKey = ticketKeyFor({ symbol, ticket: { side: draft.side, type: draft.orderType, quantity: draft.quantity, price: draft.price } });
      const identity = identityForAttempt(identityReference.current, ticketKey);
      identityReference.current = identity;
      placeOrder.mutate(orderBody(identity.clientOrderId, { symbol, draft }), {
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
    [draft, onPlaced, placeOrder, setErrorMessage, symbol, validate],
  );
  return { handleSubmit, isPending: placeOrder.isPending };
}

function useTextField(onChange: () => void, initial: string) {
  const [text, setText] = useState(initial);
  const handleChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      setText(event.target.value);
      onChange();
    },
    [onChange],
  );
  return [text, handleChange] as const;
}

function useEuJpFormState(properties: EuJpOrderFormProperties) {
  const { accountId, symbol, info, market, detail, onPlaced } = properties;
  const initialSide = useInitialSide();
  const [side, setSide] = useState<OrderSide>(initialSide);
  const [orderType, setOrderType] = useState<InternationalOrderType>("LO");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const clearError = useCallback(() => setErrorMessage(null), []);
  const [quantityText, handleQuantityChange] = useTextField(clearError, String(info.lotSize));
  const [priceText, handlePriceChange] = useTextField(clearError, "");

  const cashAvailable = detail.wallets.find((wallet) => wallet.currency === market.currency)?.available ?? 0;
  const positionAvailable = detail.positions.find((position) => position.symbol === symbol)?.available ?? 0;
  const quantity = parseQuantityInput(quantityText) ?? 0;
  const price = orderType === "LO" ? parsePriceInput(priceText, info.priceScale) : null;
  const draft = useMemo<EuJpDraft>(() => ({ side, orderType, quantity, price }), [side, orderType, quantity, price]);
  const estimate = useMemo(() => estimateEuJpOrder(draft, { market, lotSize: info.lotSize }), [draft, market, info.lotSize]);
  const formatPrice = useMemo(() => createScaledPriceFormatter(info.priceScale), [info.priceScale]);
  const validate = useCallback(
    () => validateEuJpDraft(draft, { info, estimate, cashAvailable, positionAvailable, formatPrice }),
    [draft, info, estimate, cashAvailable, positionAvailable, formatPrice],
  );
  const { handleSubmit, isPending } = useEuJpSubmit({ accountId, symbol, draft, validate, onPlaced, setErrorMessage });
  return {
    side, setSide, orderType, setOrderType, quantityText, priceText, estimate, errorMessage,
    cashAvailable, isPending, handleQuantityChange, handlePriceChange, handleSubmit,
  };
}

/** Order ticket for XETRA, LSE, Euronext Paris and TSE in the market's wallet (F-31, BR-181, BR-190). */
export function EuJpOrderForm(properties: EuJpOrderFormProperties) {
  const { symbol, info, market, detail, quote } = properties;
  const isOnline = useOnline();
  const state = useEuJpFormState(properties);
  const isPriceLost = quote?.freshness?.class === "lost";
  const isDegraded = detail.marketStatuses[market.market] === "degraded";
  const isClosed = detail.marketStatuses[market.market] === "closed";
  const submitDisabled = state.isPending || isClosed || isDegraded || isPriceLost || !isOnline;
  return (
    <form onSubmit={state.handleSubmit} className="flex flex-col gap-3 panel p-4">
      <div className="flex items-center justify-between">
        <span className="text-sm font-semibold">{displaySymbolRoot(symbol)}</span>
        <span className="text-xs text-muted-foreground">
          {exchangeDisplayName(info.exchange)} · Khả dụng: {formatMoney(state.cashAvailable, market.currency)}
        </span>
      </div>
      <SideSelector side={state.side} onSelect={state.setSide} />
      <OrderTypeSelector orderType={state.orderType} onSelect={state.setOrderType} />
      <PriceInputs priceLabel={priceLabelOf(market)} orderType={state.orderType} quantityText={state.quantityText} priceText={state.priceText} onQuantityChange={state.handleQuantityChange} onPriceChange={state.handlePriceChange} />
      <BandLine band={market.band} priceScale={info.priceScale} />
      <EstimateBox estimate={state.estimate} side={state.side} market={market} />
      {state.errorMessage && <p role="alert" className="text-xs text-destructive">{state.errorMessage}</p>}
      {isDegraded && <p className="text-xs text-destructive">Thị trường {INTERNATIONAL_MARKETS[market.market].displayName} tạm ngừng nhận lệnh mới.</p>}
      {isPriceLost && <p className="text-xs text-destructive">Mất dữ liệu giá — không thể đặt lệnh.</p>}
      {!isOnline && <p className="text-xs text-destructive">{OFFLINE_ORDER_HINT}</p>}
      <button type="submit" disabled={submitDisabled} className={`rounded-md py-2.5 text-sm font-semibold text-white disabled:opacity-50 ${state.side === "buy" ? "bg-buy" : "bg-sell"}`}>
        Đặt lệnh
      </button>
      {isClosed && <p className="text-xs text-muted-foreground">Thị trường đóng cửa</p>}
    </form>
  );
}
