import {
  FX_SPREAD_BPS,
  WALLET_CURRENCIES,
  type FxRatesResponse,
  type WalletBalance,
  type WalletCurrency,
} from "@gemtrade/contracts";
import { applyFx, fxQuote, type FxRates, type RationalRate } from "@gemtrade/trading-core";
import { useCallback, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { ApiError } from "../../api/client";
import { messageForError, messageForProblemCode } from "../../auth/error-messages";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { formatMoney } from "../../format/money";
import { createTicketIdentity, identityForAttempt, type TicketIdentity } from "../order-ticket";
import { useFxRates, usePlaceFxOrder } from "../use-trading";
import { parseMoneyInput } from "../vi-number-input";

export interface FxDialogProperties {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly wallets: readonly WalletBalance[];
}

const RATE_DISPLAY_DECIMALS = 4;
const RATE_DISPLAY_SCALE = 10_000n;
const FALLBACK_UNIT_RATE = "1";

const PAIR_FOR_CURRENCY: Readonly<Record<Exclude<WalletCurrency, "USD">, keyof FxRates>> = {
  EUR: "EURUSD",
  GBP: "GBPUSD",
  JPY: "USDJPY",
};

function indicativeQuote(
  from: WalletCurrency,
  to: WalletCurrency,
  rates: FxRatesResponse["rates"] | undefined,
): RationalRate | null {
  if (!rates || from === to) return null;
  if (from !== "USD" && rates[PAIR_FOR_CURRENCY[from]] === null) return null;
  if (to !== "USD" && rates[PAIR_FOR_CURRENCY[to]] === null) return null;
  return fxQuote(from, to, {
    EURUSD: rates.EURUSD ?? FALLBACK_UNIT_RATE,
    GBPUSD: rates.GBPUSD ?? FALLBACK_UNIT_RATE,
    USDJPY: rates.USDJPY ?? FALLBACK_UNIT_RATE,
  });
}

function formatIndicativeRate(rate: RationalRate, from: WalletCurrency, to: WalletCurrency): string {
  const scaled = (rate.num * RATE_DISPLAY_SCALE) / rate.den;
  const whole = scaled / RATE_DISPLAY_SCALE;
  const fraction = String(scaled % RATE_DISPLAY_SCALE).padStart(RATE_DISPLAY_DECIMALS, "0");
  return `1 ${from} ≈ ${whole.toString()},${fraction} ${to}`;
}

function CurrencySelect({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: WalletCurrency;
  readonly onChange: (event: ChangeEvent<HTMLSelectElement>) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <select
        value={value}
        onChange={onChange}
        className="rounded-md border bg-background px-2.5 py-1.5 text-sm"
      >
        {WALLET_CURRENCIES.map((currency) => (
          <option key={currency} value={currency}>
            {currency}
          </option>
        ))}
      </select>
    </label>
  );
}

function IndicativeRateBox({
  from,
  to,
  quote,
  estimatedTo,
}: {
  readonly from: WalletCurrency;
  readonly to: WalletCurrency;
  readonly quote: RationalRate | null;
  readonly estimatedTo: number | null;
}) {
  return (
    <div className="rounded-md border p-2.5 text-xs">
      <div className="flex justify-between">
        <span className="text-muted-foreground">Tỷ giá tham khảo</span>
        <span className="font-medium">{quote ? formatIndicativeRate(quote, from, to) : "—"}</span>
      </div>
      <div className="mt-1 flex justify-between">
        <span className="text-muted-foreground">Ước tính nhận (sau spread)</span>
        <span className="font-semibold">
          {estimatedTo !== null ? formatMoney(estimatedTo, to) : "—"}
        </span>
      </div>
    </div>
  );
}

function validateFxInputs(input: {
  readonly from: WalletCurrency;
  readonly to: WalletCurrency;
  readonly amountMinor: number | null;
  readonly availableFrom: number;
}): string | null {
  if (input.from === input.to) return messageForProblemCode("FX_SAME_CURRENCY");
  if (input.amountMinor === null) return "Vui lòng nhập số tiền hợp lệ.";
  if (input.amountMinor > input.availableFrom) return messageForProblemCode("FX_CASH_INSUFFICIENT");
  return null;
}

function useFxSubmit(input: {
  readonly from: WalletCurrency;
  readonly to: WalletCurrency;
  readonly amountMinor: number | null;
  readonly availableFrom: number;
  readonly onReset: () => void;
  readonly onOpenChange: (open: boolean) => void;
  readonly setErrorMessage: (message: string | null) => void;
}) {
  const { from, to, amountMinor, availableFrom, onReset, onOpenChange, setErrorMessage } = input;
  const identityReference = useRef<TicketIdentity>(createTicketIdentity());
  const placeFxMutation = usePlaceFxOrder();

  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const validationError = validateFxInputs({ from, to, amountMinor, availableFrom });
      if (validationError !== null || amountMinor === null) {
        setErrorMessage(validationError);
        return;
      }
      setErrorMessage(null);
      const key = `${from}|${to}|${String(amountMinor)}`;
      const identity = identityForAttempt(identityReference.current, key);
      identityReference.current = identity;

      placeFxMutation.mutate(
        { clientOrderId: identity.clientOrderId, from, to, amount: amountMinor },
        {
          onSuccess: () => {
            identityReference.current = createTicketIdentity(key);
            onReset();
            onOpenChange(false);
          },
          onError: (error) => {
            if (error instanceof ApiError && error.code === "ORDER_IDEMPOTENCY_KEY_REUSED") {
              identityReference.current = createTicketIdentity(key);
            }
            setErrorMessage(messageForError(error));
          },
        },
      );
    },
    [amountMinor, availableFrom, from, onOpenChange, onReset, placeFxMutation, setErrorMessage, to],
  );

  return { handleSubmit, isPending: placeFxMutation.isPending };
}

function useFxForm({
  open,
  wallets,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly wallets: readonly WalletBalance[];
  readonly onOpenChange: (open: boolean) => void;
}) {
  const [from, setFrom] = useState<WalletCurrency>("USD");
  const [to, setTo] = useState<WalletCurrency>("EUR");
  const [amountText, setAmountText] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const fxRatesQuery = useFxRates(open);

  const availableFrom = useMemo(
    () => wallets.find((wallet) => wallet.currency === from)?.available ?? 0,
    [wallets, from],
  );
  const amountMinor = useMemo(() => parseMoneyInput(amountText, from), [amountText, from]);
  const quote = useMemo(
    () => indicativeQuote(from, to, fxRatesQuery.data?.rates),
    [from, to, fxRatesQuery.data?.rates],
  );
  const estimatedTo = useMemo(() => {
    if (quote === null || amountMinor === null) return null;
    return estimateFxOrNull({ amountFromMinor: amountMinor, from, to, rate: quote, spreadBps: FX_SPREAD_BPS });
  }, [quote, amountMinor, from, to]);

  const handleFromChange = useCallback((event: ChangeEvent<HTMLSelectElement>) => {
    setFrom(event.target.value as WalletCurrency);
    setErrorMessage(null);
  }, []);
  const handleToChange = useCallback((event: ChangeEvent<HTMLSelectElement>) => {
    setTo(event.target.value as WalletCurrency);
    setErrorMessage(null);
  }, []);
  const handleAmountChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setAmountText(event.target.value);
    setErrorMessage(null);
  }, []);
  const handleReset = useCallback(() => setAmountText(""), []);
  const { handleSubmit, isPending } = useFxSubmit({
    from, to, amountMinor, availableFrom, onReset: handleReset, onOpenChange, setErrorMessage,
  });

  return {
    from, to, amountText, availableFrom, quote, estimatedTo, errorMessage, isPending,
    handleFromChange, handleToChange, handleAmountChange, handleSubmit,
  };
}

/** A converted amount past a safe integer has no estimate (D3); the server rejects the order. */
function estimateFxOrNull(input: Parameters<typeof applyFx>[0]): number | null {
  try {
    return applyFx(input);
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

export function FxDialog({ open, onOpenChange, wallets }: FxDialogProperties) {
  const form = useFxForm({ open, wallets, onOpenChange });
  const handleClose = useCallback(() => onOpenChange(false), [onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Đổi tiền ngoại tệ</DialogTitle>
          <DialogDescription>Thực hiện ở lần cập nhật tỷ giá kế tiếp</DialogDescription>
        </DialogHeader>
        <form onSubmit={form.handleSubmit} className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3">
            <CurrencySelect label="Từ ví" value={form.from} onChange={form.handleFromChange} />
            <CurrencySelect label="Sang ví" value={form.to} onChange={form.handleToChange} />
          </div>
          <div className="flex flex-col gap-1 text-xs">
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">Số tiền</span>
              <input
                type="text"
                inputMode="decimal"
                value={form.amountText}
                onChange={form.handleAmountChange}
                placeholder="1.000,00"
                className="rounded-md border bg-background px-2.5 py-1.5 text-sm"
              />
            </label>
            <span className="text-muted-foreground">
              Khả dụng: {formatMoney(form.availableFrom, form.from)}
            </span>
          </div>
          <IndicativeRateBox from={form.from} to={form.to} quote={form.quote} estimatedTo={form.estimatedTo} />
          {form.errorMessage && (
            <p role="alert" className="text-xs text-destructive">
              {form.errorMessage}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={handleClose}>
              Đóng
            </Button>
            <Button type="submit" disabled={form.isPending}>
              Xác nhận đổi tiền
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
