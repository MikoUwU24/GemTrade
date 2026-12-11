import { createScaledPriceFormatter } from "../../../lib/format-number";

interface RepriceDialogProperties {
  readonly oldPrice: number;
  readonly newPrice: number;
  readonly priceScale: number;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  readonly error?: string | null;
  readonly busy?: boolean;
}

export function RepriceDialog({ oldPrice, newPrice, priceScale, onConfirm, onCancel, error, busy = false }: RepriceDialogProperties) {
  const formatPrice = createScaledPriceFormatter(priceScale);
  return (
    <div role="dialog" aria-label="Xác nhận đổi giá" className="pointer-events-auto absolute right-12 top-2 z-20 rounded border bg-background p-3 text-sm shadow">
      <p>Đổi giá {formatPrice(oldPrice)} thành {formatPrice(newPrice)}?</p>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <div className="mt-2 flex gap-3">
        <button type="button" onClick={onConfirm} disabled={busy}>Xác nhận</button>
        <button type="button" onClick={onCancel}>Không</button>
      </div>
    </div>
  );
}
