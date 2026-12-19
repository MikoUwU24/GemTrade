import {
  CONTINUOUS_FUTURES_ALIASES,
  type AccountKind,
  type Order,
  type OrderExits,
  type OrderSide,
  type OrderType,
  type TradingInfo,
} from "@gemtrade/contracts";
import { zodResolver } from "@hookform/resolvers/zod";
import { useCallback, useMemo, useRef, useState } from "react";
import { useForm, useWatch, type UseFormRegister } from "react-hook-form";
import { z } from "zod";
import { ApiError } from "../api/client";
import { messageForError } from "../auth/error-messages";
import { createScaledPriceFormatter, formatNumber } from "../lib/format-number";
import { priceColor, priceColorClass } from "../pages/board/price-color";
import {
  createTicketIdentity,
  estimateTicket,
  formatPendingT2Message,
  identityForAttempt,
  resolvedContractLabel,
  ticketKeyFor,
  validateTicket,
  type OrderTicket,
  type TicketContext,
  type TicketEstimate,
  type TicketIdentity,
} from "./order-ticket";
import { ExitsFields } from "./ConditionalOrderForm";
import { buildExits, EMPTY_EXITS, type ExitsDraft } from "./conditional-form";
import { useInitialSide } from "./initial-side";
import { usePlaceOrder } from "./use-trading";
import { parsePriceInput, parseQuantityInput } from "./vi-number-input";
import { OFFLINE_ORDER_HINT, useOnline } from "../pwa/use-online";

const ORDER_TYPES_BASE: readonly OrderType[] = ["LO", "MKT", "ATO", "ATC"];
const ORDER_TYPES_FUTURES: readonly OrderType[] = ["LO", "MKT"];
const ACCOUNT_KIND_LABELS: Readonly<Record<AccountKind, string>> = {
  base: "cơ sở",
  derivatives: "phái sinh",
  international: "quốc tế",
};

const formSchema = z.object({
  side: z.enum(["buy", "sell"]),
  type: z.enum(["LO", "MKT", "ATO", "ATC"]),
  quantity: z.string(),
  priceText: z.string(),
});

type FormValues = z.infer<typeof formSchema>;

export interface OrderFormProperties {
  readonly accountId: string;
  readonly accountKind: AccountKind;
  readonly symbol: string;
  readonly context: TicketContext;
  readonly onSelectSymbol?: (symbol: string) => void;
  readonly onPlaced?: (order: Order) => void;
}

function accountMismatchMessage(accountKind: AccountKind, info: TradingInfo): string | null {
  const tradesOnDerivatives = info.kind === "future";
  if (tradesOnDerivatives === (accountKind === "derivatives")) return null;
  return `Mã này không giao dịch trên tài khoản ${ACCOUNT_KIND_LABELS[accountKind]}.`;
}

function typeLabel(type: OrderType): string {
  return type === "MKT" ? "Thị trường" : type;
}

function ReferenceStrip({ info }: { readonly info: TradingInfo }) {
  if (!info.limits) return null;
  const formatPrice = createScaledPriceFormatter(info.priceScale);
  const { ceil, floor, ref } = info.limits;
  const limits = { ceil, floor, ref };
  return (
    <div className="flex items-center gap-3 text-xs">
      <span className={priceColorClass(priceColor(ceil, limits))}>Trần {formatPrice(ceil)}</span>
      <span className={priceColorClass(priceColor(ref, limits))}>TC {formatPrice(ref)}</span>
      <span className={priceColorClass(priceColor(floor, limits))}>Sàn {formatPrice(floor)}</span>
    </div>
  );
}

function EstimateSummary({
  estimate,
  side,
  isFutures,
}: {
  readonly estimate: TicketEstimate | null;
  readonly side: OrderSide;
  readonly isFutures: boolean;
}) {
  if (!estimate) return null;
  const totalLabel = isFutures ? "Ký quỹ ước tính" : side === "buy" ? "Tổng phong tỏa" : "Tiền nhận ước tính";
  return (
    <dl className="grid grid-cols-2 gap-1 rounded-md border p-2.5 text-xs">
      <dt className="text-muted-foreground">Giá trị</dt>
      <dd className="text-right font-medium">{formatNumber(estimate.value)} đ</dd>
      <dt className="text-muted-foreground">Phí ước tính</dt>
      <dd className="text-right">{formatNumber(estimate.fee)} đ</dd>
      {(side === "sell" || isFutures) && (
        <>
          <dt className="text-muted-foreground">{isFutures ? "Thuế ước tính" : "Thuế bán"}</dt>
          <dd className="text-right">{formatNumber(estimate.tax)} đ</dd>
        </>
      )}
      <dt className="font-medium">{totalLabel}</dt>
      <dd className="text-right font-semibold">{formatNumber(estimate.total)} đ</dd>
    </dl>
  );
}

function FuturesQuickPick({
  symbol,
  onSelectSymbol,
}: {
  readonly symbol: string;
  readonly onSelectSymbol?: (symbol: string) => void;
}) {
  const handlePick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      const alias = event.currentTarget.dataset["alias"];
      if (alias) onSelectSymbol?.(alias);
    },
    [onSelectSymbol],
  );
  if (!onSelectSymbol) return null;
  return (
    <div className="flex items-center gap-1.5">
      {CONTINUOUS_FUTURES_ALIASES.map((alias) => (
        <button
          key={alias}
          type="button"
          data-alias={alias}
          aria-pressed={symbol === alias}
          onClick={handlePick}
          className={`rounded border px-2 py-0.5 text-xs ${symbol === alias ? "border-primary bg-primary/10 font-medium" : "text-muted-foreground"}`}
        >
          {alias}
        </button>
      ))}
    </div>
  );
}

function SideSelector({
  activeSide,
  onSelect,
}: {
  readonly activeSide: OrderSide;
  readonly onSelect: (side: OrderSide) => void;
}) {
  const handleClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      const side = event.currentTarget.dataset["side"] as OrderSide | undefined;
      if (side) onSelect(side);
    },
    [onSelect],
  );
  return (
    <div className="grid grid-cols-2 gap-1.5">
      {(["buy", "sell"] as const).map((side) => {
        const active = activeSide === side;
        const color = side === "buy" ? "bg-buy text-white" : "bg-sell text-white";
        return (
          <button
            key={side}
            type="button"
            data-side={side}
            aria-pressed={active}
            onClick={handleClick}
            className={`rounded-md py-1.5 text-sm font-medium ${active ? color : "border text-muted-foreground"}`}
          >
            {side === "buy" ? "Mua" : "Bán"}
          </button>
        );
      })}
    </div>
  );
}

function OrderTypeSelector({
  orderTypes,
  activeType,
  onSelect,
}: {
  readonly orderTypes: readonly OrderType[];
  readonly activeType: OrderType;
  readonly onSelect: (type: OrderType) => void;
}) {
  const handleClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      const type = event.currentTarget.dataset["type"] as OrderType | undefined;
      if (type) onSelect(type);
    },
    [onSelect],
  );
  return (
    <div className="flex flex-wrap gap-1.5">
      {orderTypes.map((orderType) => (
        <button
          key={orderType}
          type="button"
          data-type={orderType}
          aria-pressed={activeType === orderType}
          onClick={handleClick}
          className={`rounded-md border px-2.5 py-1 text-xs font-medium ${activeType === orderType ? "border-primary bg-primary/10" : "text-muted-foreground"}`}
        >
          {typeLabel(orderType)}
        </button>
      ))}
    </div>
  );
}

function TicketInputs({
  register,
  showPrice,
}: {
  readonly register: UseFormRegister<FormValues>;
  readonly showPrice: boolean;
}) {
  return (
    <>
      <label className="flex flex-col gap-1 text-xs">
        <span className="text-muted-foreground">Khối lượng</span>
        <input
          type="text"
          inputMode="numeric"
          {...register("quantity")}
          className="rounded-md border bg-background px-2.5 py-1.5 text-sm"
        />
      </label>
      {showPrice && (
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">Giá</span>
          <input
            type="text"
            inputMode="decimal"
            {...register("priceText")}
            className="rounded-md border bg-background px-2.5 py-1.5 text-sm"
          />
        </label>
      )}
    </>
  );
}

/** Client checks for the ticket and any attached exits; `attached` is set only when both pass. */
function prepareSubmission(
  ticket: OrderTicket,
  context: TicketContext,
  exits: ExitsDraft | null,
): { readonly errors: readonly string[]; readonly attached: OrderExits | null } {
  const exitSide: OrderSide = ticket.side === "buy" ? "sell" : "buy";
  const builtExits = exits === null ? null : buildExits(exits, context.info, exitSide);
  const errors = [...validateTicket(ticket, context), ...(builtExits?.ok === false ? builtExits.errors : [])];
  return { errors, attached: builtExits?.ok === true ? builtExits.value : null };
}

function serverErrorMessage(error: unknown, ticket: OrderTicket, context: TicketContext): string {
  const coveredBySettlement =
    error instanceof ApiError &&
    error.code === "ORDER_POSITION_INSUFFICIENT" &&
    context.position !== undefined &&
    ticket.quantity <= context.position.available + context.position.pending;
  const t2 = coveredBySettlement && context.position ? formatPendingT2Message(context.position) : null;
  return t2 ?? messageForError(error);
}

function useOrderSubmission(input: {
  readonly accountId: string;
  readonly symbol: string;
  readonly ticket: OrderTicket;
  readonly context: TicketContext;
  /** Attached exits (R3 / FR1) when the "kèm theo" section is open; null otherwise. */
  readonly exits: ExitsDraft | null;
  readonly onPlaced?: (order: Order) => void;
}) {
  const { accountId, symbol, ticket, context, exits, onPlaced } = input;
  const placeOrder = usePlaceOrder(accountId);
  const [clientErrors, setClientErrors] = useState<readonly string[]>([]);
  const [serverError, setServerError] = useState<string | null>(null);
  const identityReference = useRef<TicketIdentity>(createTicketIdentity());

  const submit = useCallback(async () => {
    setServerError(null);
    const { errors, attached } = prepareSubmission(ticket, context, exits);
    setClientErrors(errors);
    if (errors.length > 0) return;

    const ticketKey = ticketKeyFor({ symbol, ticket, exits: attached });
    const identity = identityForAttempt(identityReference.current, ticketKey);
    identityReference.current = identity;
    try {
      const order = await placeOrder.mutateAsync({
        clientOrderId: identity.clientOrderId,
        symbol,
        side: ticket.side,
        type: ticket.type,
        quantity: ticket.quantity,
        ...(ticket.type === "LO" && ticket.price !== null ? { limitPrice: ticket.price } : {}),
        ...(attached === null ? {} : { exits: attached }),
      });
      identityReference.current = createTicketIdentity(ticketKey);
      onPlaced?.(order);
    } catch (error) {
      // The server refused this key for good (e.g. the alias rolled overnight); a retry needs a new one.
      if (error instanceof ApiError && error.code === "ORDER_IDEMPOTENCY_KEY_REUSED") {
        identityReference.current = createTicketIdentity(ticketKey);
      }
      setServerError(serverErrorMessage(error, ticket, context));
    }
  }, [context, exits, onPlaced, placeOrder, symbol, ticket]);

  return { submit, clientErrors, serverError, isPending: placeOrder.isPending };
}

function AttachedExits({
  open,
  onToggle,
  value,
  onChange,
}: {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly value: ExitsDraft;
  readonly onChange: (next: ExitsDraft) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="self-start text-xs font-medium text-primary hover:underline"
      >
        Cắt lỗ / Chốt lời kèm theo
      </button>
      {open && <ExitsFields value={value} onChange={onChange} />}
    </div>
  );
}

/** R3 (base buys) and FR1 (futures, either side): `exits` is null while the section is closed. */
function useAttachedExits(canAttachExits: boolean) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState<ExitsDraft>(EMPTY_EXITS);
  const onToggle = useCallback(() => setOpen((previous) => !previous), []);
  return {
    canAttachExits,
    exits: canAttachExits && open ? value : null,
    exitsPanel: { open, onToggle, value, onChange: setValue },
  };
}

function TicketErrors({
  clientErrors,
  serverError,
}: {
  readonly clientErrors: readonly string[];
  readonly serverError: string | null;
}) {
  return (
    <div role="alert" className="flex flex-col gap-1">
      {clientErrors.map((error) => (
        <p key={error} className="text-xs text-destructive">{error}</p>
      ))}
      {serverError && <p className="text-xs text-destructive">{serverError}</p>}
    </div>
  );
}

function OrderFormHeader({ symbol, info }: { readonly symbol: string; readonly info: TradingInfo }) {
  const contractLabel = resolvedContractLabel(info);
  return (
    <div className="flex items-center justify-between">
      <div className="flex flex-col">
        <span className="text-sm font-semibold">{symbol}</span>
        {contractLabel && <span className="text-xs text-muted-foreground">Hợp đồng: {contractLabel}</span>}
      </div>
      <ReferenceStrip info={info} />
    </div>
  );
}

function useTicket(values: Partial<FormValues>, priceScale: number): OrderTicket {
  const side = values.side ?? "buy";
  const orderType = values.type ?? "LO";
  return useMemo(
    () => ({
      side,
      type: orderType,
      quantity: parseQuantityInput(values.quantity ?? "") ?? 0,
      price: orderType === "LO" ? parsePriceInput(values.priceText ?? "", priceScale) : null,
    }),
    [side, orderType, values.quantity, values.priceText, priceScale],
  );
}

export function OrderForm({ accountId, accountKind, symbol, context, onSelectSymbol, onPlaced }: OrderFormProperties) {
  const { info } = context;
  const isOnline = useOnline();
  const isFutures = info.futures !== null;
  const mismatch = accountMismatchMessage(accountKind, info);
  const initialSide = useInitialSide();
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: { side: initialSide, type: "LO", quantity: String(info.lotSize), priceText: "" },
  });
  const values = useWatch({ control: form.control });
  const ticket = useTicket(values, info.priceScale);
  const { side, type: orderType } = ticket;
  const estimate = useMemo(() => estimateTicket(ticket, context), [ticket, context]);
  const { canAttachExits, exits, exitsPanel } = useAttachedExits(
    accountKind === "derivatives" || (accountKind === "base" && side === "buy"),
  );
  const { submit, clientErrors, serverError, isPending } = useOrderSubmission({ accountId, symbol, ticket, context, exits, onPlaced });
  const handleSide = useCallback((side: OrderSide) => form.setValue("side", side), [form]);
  const handleType = useCallback((type: OrderType) => form.setValue("type", type), [form]);
  const handleFormSubmit = useMemo(() => form.handleSubmit(submit), [form, submit]);

  return (
    <form onSubmit={handleFormSubmit} className="flex flex-col gap-3 panel p-4">
      <OrderFormHeader symbol={symbol} info={info} />
      {accountKind === "derivatives" && <FuturesQuickPick symbol={symbol} onSelectSymbol={onSelectSymbol} />}
      {mismatch && <p role="alert" className="text-xs text-destructive">{mismatch}</p>}
      <SideSelector activeSide={side} onSelect={handleSide} />
      <OrderTypeSelector
        orderTypes={isFutures ? ORDER_TYPES_FUTURES : ORDER_TYPES_BASE}
        activeType={orderType}
        onSelect={handleType}
      />
      <TicketInputs register={form.register} showPrice={orderType === "LO"} />
      {canAttachExits && <AttachedExits {...exitsPanel} />}
      <EstimateSummary estimate={estimate} side={side} isFutures={isFutures} />
      <TicketErrors clientErrors={clientErrors} serverError={serverError} />
      {!isOnline && <p className="text-xs text-destructive">{OFFLINE_ORDER_HINT}</p>}
      <button
        type="submit"
        disabled={isPending || mismatch !== null || !isOnline}
        className={`rounded-md py-2.5 text-sm font-semibold text-white disabled:opacity-50 ${side === "buy" ? "bg-buy" : "bg-sell"}`}
      >
        Đặt lệnh
      </button>
    </form>
  );
}
