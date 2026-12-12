import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GlobalShortcuts } from "./GlobalShortcuts";
import { ShortcutProvider, useShortcuts, type PageShortcutHandlers } from "./shortcut-context";
import { BUY_SELL_SEARCH_HINT, SHORTCUT_HELP, TIMEFRAME_KEYS } from "./shortcut-map";

interface Registrations {
  readonly openSearch?: (query: string) => void;
  readonly page?: PageShortcutHandlers;
}

function Register({ openSearch, page }: Registrations) {
  const shortcuts = useShortcuts();
  useEffect(() => (openSearch ? shortcuts?.registerSearch(openSearch) : undefined), [openSearch, shortcuts]);
  useEffect(() => (page ? shortcuts?.registerPageShortcuts(page) : undefined), [page, shortcuts]);
  return null;
}

function renderWithShortcuts(registrations: Registrations, ui: ReactNode = null) {
  return render(
    <ShortcutProvider>
      <GlobalShortcuts />
      <Register {...registrations} />
      {ui}
    </ShortcutProvider>,
  );
}

afterEach(cleanup);

describe("global shortcuts (F-28, RF10)", () => {
  it("ignores letters while typing and with modifiers", () => {
    const open = vi.fn();
    renderWithShortcuts({ openSearch: open }, <input aria-label="ô" />);
    const input = screen.getByLabelText("ô");
    fireEvent.keyDown(input, { key: "f" });
    fireEvent.keyDown(document.body, { key: "f", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "f", metaKey: true });
    fireEvent.keyDown(document.body, { key: "f", altKey: true });
    expect(open).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "f" });
    expect(open).toHaveBeenCalledWith("F");
  });

  it("ignores keys from inside a dialog", () => {
    const open = vi.fn();
    const timeframe = vi.fn();
    renderWithShortcuts({ openSearch: open, page: { timeframe } }, <div role="dialog" aria-label="Hộp thoại"><button type="button">Nút</button></div>);
    fireEvent.keyDown(screen.getByRole("button", { name: "Nút" }), { key: "2" });
    fireEvent.keyDown(screen.getByRole("button", { name: "Nút" }), { key: "f" });
    expect(timeframe).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("ignores keys on the page while a modal is open", () => {
    const timeframe = vi.fn();
    renderWithShortcuts({ page: { timeframe } }, <div role="dialog" aria-modal="true" aria-label="Tour" />);
    fireEvent.keyDown(document.body, { key: "2" });
    expect(timeframe).not.toHaveBeenCalled();
  });

  it("B and S open the ticket on the symbol page instead of search", () => {
    const open = vi.fn();
    const buy = vi.fn();
    const sell = vi.fn();
    renderWithShortcuts({ openSearch: open, page: { buy, sell } });
    fireEvent.keyDown(document.body, { key: "b" });
    fireEvent.keyDown(document.body, { key: "S" });
    expect(buy).toHaveBeenCalledTimes(1);
    expect(sell).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it("B opens search where no page registered a ticket", () => {
    const open = vi.fn();
    renderWithShortcuts({ openSearch: open });
    fireEvent.keyDown(document.body, { key: "b" });
    expect(open).toHaveBeenCalledWith("B");
  });
});

describe("timeframe keys and help (F-28)", () => {
  it("maps 1…7 to the timeframes in display order", () => {
    expect(TIMEFRAME_KEYS).toEqual({ "1": "1m", "2": "5m", "3": "15m", "4": "1h", "5": "1D", "6": "1W", "7": "1M" });
  });

  it("2 switches to 5m only when a page registered timeframes", () => {
    const timeframe = vi.fn();
    const { unmount } = renderWithShortcuts({});
    fireEvent.keyDown(document.body, { key: "2" });
    unmount();
    renderWithShortcuts({ page: { timeframe } });
    fireEvent.keyDown(document.body, { key: "2" });
    expect(timeframe).toHaveBeenCalledTimes(1);
    expect(timeframe).toHaveBeenCalledWith("5m");
  });

  it("? opens the help dialog listing every shortcut and the / hint for B and S", async () => {
    renderWithShortcuts({});
    act(() => {
      fireEvent.keyDown(document.body, { key: "?" });
    });
    const dialog = await screen.findByRole("dialog", { name: "Phím tắt" });
    for (const row of SHORTCUT_HELP) expect(within(dialog).getByText(row.keys)).toBeTruthy();
    expect(within(dialog).getByText(BUY_SELL_SEARCH_HINT)).toBeTruthy();
  });
});
