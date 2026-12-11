import { CHART_COMPARE_MAX } from "@gemtrade/contracts";
import { useCallback, type MouseEvent } from "react";

import { SymbolSearch } from "../../search/SymbolSearch";

interface ComparePickerProperties {
  readonly mainSymbol: string;
  readonly symbols: readonly string[];
  readonly onChange: (symbols: string[]) => void;
}

export function ComparePicker({ mainSymbol, symbols, onChange }: ComparePickerProperties) {
  const atLimit = symbols.length >= CHART_COMPARE_MAX;
  const add = useCallback((symbol: string) => {
    if (!atLimit && symbol !== mainSymbol && !symbols.includes(symbol)) onChange([...symbols, symbol]);
  }, [atLimit, mainSymbol, onChange, symbols]);
  const remove = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    onChange(symbols.filter((symbol) => symbol !== event.currentTarget.value));
  }, [onChange, symbols]);
  return (
    <div role="group" aria-label="So sánh mã" className="flex flex-wrap items-center gap-2">
      {!atLimit && <SymbolSearch className="w-40" label="Thêm mã so sánh" onSelectSymbol={add} />}
      {symbols.map((symbol) => (
        <button key={symbol} type="button" aria-label={`Bỏ so sánh ${symbol}`} className="rounded border px-2 py-1 text-xs" value={symbol} onClick={remove}>
          {symbol} ×
        </button>
      ))}
    </div>
  );
}
