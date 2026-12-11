import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useCallback, type MouseEvent } from "react";

import { ComparePicker } from "./ComparePicker";

vi.mock("../../search/SymbolSearch", () => {
  function MockSymbolSearch({ onSelectSymbol }: { readonly onSelectSymbol: (symbol: string) => void }) {
    const select = useCallback((event: MouseEvent<HTMLButtonElement>) => onSelectSymbol(event.currentTarget.value), [onSelectSymbol]);
    return ["FPT", "SSI", "VNINDEX"].map((symbol) => <button key={symbol} value={symbol} onClick={select}>{symbol} result</button>);
  }
  return { SymbolSearch: MockSymbolSearch };
});
afterEach(cleanup);

it("accepts an index but refuses the main symbol, duplicates and a fourth symbol", () => {
  const onChange = vi.fn();
  const { rerender } = render(<ComparePicker mainSymbol="FPT" symbols={["SSI", "VNM"]} onChange={onChange} />);
  fireEvent.click(screen.getByRole("button", { name: "FPT result" }));
  fireEvent.click(screen.getByRole("button", { name: "SSI result" }));
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "VNINDEX result" }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith(["SSI", "VNM", "VNINDEX"]);
  rerender(<ComparePicker mainSymbol="FPT" symbols={["SSI", "VNM", "HPG"]} onChange={onChange} />);
  expect(screen.queryByRole("button", { name: "VNINDEX result" })).toBeNull();
});
