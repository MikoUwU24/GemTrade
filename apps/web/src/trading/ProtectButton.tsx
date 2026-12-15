import { useCallback } from "react";

export function ProtectButton({
  symbol,
  onProtect,
}: {
  readonly symbol: string;
  readonly onProtect: (symbol: string) => void;
}) {
  const handleProtect = useCallback(() => onProtect(symbol), [onProtect, symbol]);
  return (
    <button
      type="button"
      onClick={handleProtect}
      aria-label={`Đặt cắt lỗ / chốt lời ${symbol}`}
      className="self-start whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] hover:bg-muted"
    >
      Cắt lỗ / chốt lời
    </button>
  );
}
