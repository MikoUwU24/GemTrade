import type { ConditionalOrderType, OrderSide, TradingInfo } from "@gemtrade/contracts";
import type { ConditionalKind } from "@gemtrade/trading-core";
import { useCallback, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { ApiError } from "../api/client";
import {
  buildConditionalBody,
  CONDITIONAL_KIND_LABELS,
  conditionalSubmitErrorMessage,
  EMPTY_EXITS,
  type ExitLegDraft,
  type ExitsDraft,
} from "./conditional-form";
import { useCreateConditionalOrder, useTradingInfo } from "./use-trading";
import { OFFLINE_ORDER_HINT, useOnline } from "../pwa/use-online";

const LEG_FIELD: Readonly<Record<ConditionalKind, keyof ExitsDraft>> = {
  stop_loss: "stopLoss",
  take_profit: "takeProfit",
};

const ORDER_TYPE_LABELS: Readonly<Record<ConditionalOrderType, string>> = { MKT: "Thị trường", LO: "LO" };
const CLOSING_LABEL: Readonly<Record<OrderSide, string>> = {
  buy: "Mua đóng vị thế",
  sell: "Bán đóng vị thế",
};

function LegPriceInputs({
  lower,
  leg,
  update,
}: {
  readonly lower: string;
  readonly leg: ExitLegDraft;
  readonly update: (patch: Partial<ExitLegDraft>) => void;
}) {
  const handleTrigger = useCallback((event: ChangeEvent<HTMLInputElement>) => update({ triggerText: event.target.value }), [update]);
  const handleType = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => update({ orderType: event.target.value as ConditionalOrderType }),
    [update],
  );
  const handleLimit = useCallback((event: ChangeEvent<HTMLInputElement>) => update({ limitText: event.target.value }), [update]);
  const inputClass = "rounded-md border bg-background px-2 py-1 text-sm";
  return (
    <div className="grid grid-cols-3 gap-1.5">
      <input
        type="text"
        inputMode="decimal"
        aria-label={`Giá kích hoạt ${lower}`}
        placeholder="Giá kích hoạt"
        value={leg.triggerText}
        onChange={handleTrigger}
        className={inputClass}
      />
      <select aria-label={`Lệnh gửi ${lower}`} value={leg.orderType} onChange={handleType} className={inputClass}>
        {(["MKT", "LO"] as const).map((type) => (
          <option key={type} value={type}>
            {ORDER_TYPE_LABELS[type]}
          </option>
        ))}
      </select>
      {leg.orderType === "LO" && (
        <input
          type="text"
          inputMode="decimal"
          aria-label={`Giá đặt ${lower}`}
          placeholder="Giá đặt"
          value={leg.limitText}
          onChange={handleLimit}
          className={inputClass}
        />
      )}
    </div>
  );
}

function ExitLegFields({
  kind,
  leg,
  onChange,
}: {
  readonly kind: ConditionalKind;
  readonly leg: ExitLegDraft;
  readonly onChange: (kind: ConditionalKind, next: ExitLegDraft) => void;
}) {
  const label = CONDITIONAL_KIND_LABELS[kind];
  const update = useCallback((patch: Partial<ExitLegDraft>) => onChange(kind, { ...leg, ...patch }), [kind, leg, onChange]);
  const handleEnabled = useCallback((event: ChangeEvent<HTMLInputElement>) => update({ enabled: event.target.checked }), [update]);
  return (
    <fieldset className="flex flex-col gap-1.5 rounded-md border p-2 text-xs">
      <label className="flex items-center gap-2 font-medium">
        <input type="checkbox" checked={leg.enabled} onChange={handleEnabled} />
        {label}
      </label>
      {leg.enabled && <LegPriceInputs lower={label.toLowerCase()} leg={leg} update={update} />}
    </fieldset>
  );
}

/** Stop-loss and take-profit inputs; both enabled make an OCO pair. Shared with the buy ticket. */
export function ExitsFields({ value, onChange }: { readonly value: ExitsDraft; readonly onChange: (next: ExitsDraft) => void }) {
  const handleLeg = useCallback(
    (kind: ConditionalKind, next: ExitLegDraft) => onChange({ ...value, [LEG_FIELD[kind]]: next }),
    [onChange, value],
  );
  return (
    <div className="flex flex-col gap-1.5">
      <ExitLegFields kind="stop_loss" leg={value.stopLoss} onChange={handleLeg} />
      <ExitLegFields kind="take_profit" leg={value.takeProfit} onChange={handleLeg} />
    </div>
  );
}

export interface ConditionalOrderFormProperties {
  readonly accountId: string;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly defaultQuantity: number;
  readonly onDone: () => void;
}

function useConditionalSubmit(input: { readonly accountId: string; readonly onDone: () => void }) {
  const create = useCreateConditionalOrder(input.accountId);
  const [errors, setErrors] = useState<readonly string[]>([]);
  // Kept across retries of the same draft so a lost response is deduplicated by the server.
  const requestId = useRef<string>(crypto.randomUUID());
  const submit = useCallback(
    async (draft: {
      readonly symbol: string;
      readonly side: OrderSide;
      readonly quantityText: string;
      readonly exits: ExitsDraft;
      readonly info: TradingInfo;
    }) => {
      const built = buildConditionalBody({ clientRequestId: requestId.current, ...draft });
      if (!built.ok) {
        setErrors(built.errors);
        return;
      }
      setErrors([]);
      try {
        await create.mutateAsync(built.value);
        requestId.current = crypto.randomUUID();
        input.onDone();
      } catch (error) {
        // A changed draft under a used id is refused for good; the next attempt needs a new id.
        if (error instanceof ApiError && error.code === "ORDER_IDEMPOTENCY_KEY_REUSED") requestId.current = crypto.randomUUID();
        setErrors([conditionalSubmitErrorMessage(error, draft.side)]);
      }
    },
    [create, input],
  );
  return { submit, errors, isPending: create.isPending };
}

function SubmitArea({
  side,
  errors,
  isOnline,
  disabled,
}: {
  readonly side: OrderSide;
  readonly errors: readonly string[];
  readonly isOnline: boolean;
  readonly disabled: boolean;
}) {
  const buttonColor = side === "buy" ? "bg-buy" : "bg-sell";
  return (
    <>
      <div role="alert" className="flex flex-col gap-1">
        {errors.map((error) => (
          <p key={error} className="text-xs text-destructive">
            {error}
          </p>
        ))}
      </div>
      {!isOnline && <p className="text-xs text-destructive">{OFFLINE_ORDER_HINT}</p>}
      <button
        type="submit"
        disabled={disabled}
        className={`rounded-md ${buttonColor} py-2 text-sm font-semibold text-white disabled:opacity-50`}
      >
        Đặt lệnh điều kiện
      </button>
    </>
  );
}

export function ConditionalOrderForm({ accountId, symbol, side, defaultQuantity, onDone }: ConditionalOrderFormProperties) {
  const info = useTradingInfo(symbol);
  const isOnline = useOnline();
  const [quantityText, setQuantityText] = useState(String(defaultQuantity));
  const [exits, setExits] = useState<ExitsDraft>(EMPTY_EXITS);
  const { submit, errors, isPending } = useConditionalSubmit({ accountId, onDone });
  const handleQuantity = useCallback((event: ChangeEvent<HTMLInputElement>) => setQuantityText(event.target.value), []);
  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (info.data) void submit({ symbol, side, quantityText, exits, info: info.data });
    },
    [exits, info.data, quantityText, side, submit, symbol],
  );
  return (
    <form onSubmit={handleSubmit} aria-label={`Đặt cắt lỗ / chốt lời ${symbol}`} className="flex flex-col gap-2 rounded-md border p-3">
      <div className="flex items-center justify-between text-sm font-semibold">
        <span>Đặt cắt lỗ / chốt lời {symbol}</span>
        <button type="button" onClick={onDone} className="text-xs font-normal text-muted-foreground hover:underline">
          Đóng
        </button>
      </div>
      <p className="text-xs font-medium text-muted-foreground">{CLOSING_LABEL[side]}</p>
      <label className="flex flex-col gap-1 text-xs">
        <span className="text-muted-foreground">Khối lượng</span>
        <input
          type="text"
          inputMode="numeric"
          value={quantityText}
          onChange={handleQuantity}
          className="rounded-md border bg-background px-2.5 py-1.5 text-sm"
        />
      </label>
      <ExitsFields value={exits} onChange={setExits} />
      <SubmitArea side={side} errors={errors} isOnline={isOnline} disabled={isPending || !info.data || !isOnline} />
    </form>
  );
}
