import type { OrderSide } from "@gemtrade/contracts";
import { useCallback, type MouseEvent } from "react";

export type InternationalOrderType = "LO" | "MKT";

const ORDER_TYPES: readonly InternationalOrderType[] = ["LO", "MKT"];

export function SideSelector({ side, onSelect }: { readonly side: OrderSide; readonly onSelect: (next: OrderSide) => void }) {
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

export function OrderTypeSelector({
  orderType,
  onSelect,
}: {
  readonly orderType: InternationalOrderType;
  readonly onSelect: (next: InternationalOrderType) => void;
}) {
  const handleClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      const next = event.currentTarget.dataset["type"] as InternationalOrderType | undefined;
      if (next) onSelect(next);
    },
    [onSelect],
  );
  return (
    <div className="flex flex-wrap gap-1.5">
      {ORDER_TYPES.map((option) => (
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
