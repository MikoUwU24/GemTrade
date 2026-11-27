import type { Quote } from "@gemtrade/contracts";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { createMarketStore } from "../../realtime/market-store";
import { RealtimeProvider } from "../../realtime/RealtimeProvider";
import { createWsClient, type SocketLike } from "../../realtime/ws-client";
import { BoardTable } from "./BoardTable";
import { QuoteCell } from "./QuoteCell";
import { SessionBadge } from "./SessionBadge";

const BASE_PX = 100_000;
const CEIL_PX = 107_000;
const FLOOR_PX = 93_000;
const UP_PX = 102_000;
const DOWN_PX = 99_000;
const ROW_COUNT = 100;
const BATCH_WINDOW_MS = 60;
const DELAY_MS = 1200;
const SYMBOL_PAD_WIDTH = 3;
const INITIAL_END_INDEX = 5;
const INITIAL_WINDOW: readonly [number, number] = [0, INITIAL_END_INDEX];
const INITIAL_SUB_COUNT = 26;
const SCROLLED_START_INDEX = 50;
const SCROLLED_END_INDEX = 55;
const SCROLLED_WINDOW: readonly [number, number] = [SCROLLED_START_INDEX, SCROLLED_END_INDEX];
const FRAME_TIME_MS = 16;

class FakeSocket implements SocketLike {
  readyState = 1;
  readonly sent: Array<{ readonly op: string; readonly ch?: readonly string[] }> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { readonly data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  send(data: string): void {
    this.sent.push(JSON.parse(data) as { readonly op: string; readonly ch?: readonly string[] });
  }

  close(): void {
    this.readyState = 3;
  }
}

function makeQuote(sym: string, px = BASE_PX, vol = 0): Quote {
  return {
    v: 1,
    sym,
    ts: 0,
    px,
    ref: BASE_PX,
    ceil: CEIL_PX,
    floor: FLOOR_PX,
    open: 0,
    high: 0,
    low: 0,
    chg: px - BASE_PX,
    chgPct: 0,
    vol,
    bid: [],
    ask: [],
    session: "CLOSED",
  };
}

function setupBoardHarness() {
  const socket = new FakeSocket();
  const store = createMarketStore();
  const symbols = Array.from(
    { length: ROW_COUNT },
    (_, index) => `SYM${String(index).padStart(SYMBOL_PAD_WIDTH, "0")}`,
  );
  store.seedQuotes(symbols.map((sym) => makeQuote(sym, BASE_PX, 0)));
  const client = createWsClient({
    url: "ws://localhost/ws?v=1",
    socketFactory: () => socket,
    store,
  });
  socket.onopen?.();
  return { socket, store, symbols, client };
}

class RafRecorder {
  readonly callbacks: FrameRequestCallback[] = [];

  readonly schedule = (callback: FrameRequestCallback): number => {
    this.callbacks.push(callback);
    return this.callbacks.length;
  };

  flush(): void {
    for (const callback of this.callbacks.splice(0)) callback(FRAME_TIME_MS);
  }
}

afterEach(cleanup);

describe("BoardTable", () => {
  it("subscribes only rows inside the visible window ± 20 and unsubscribes rows scrolled out, while showing last close outside session (Review Focus 3)", async () => {
    const { socket, store, symbols, client } = setupBoardHarness();

    const { rerender } = render(
      <RealtimeProvider client={client} store={store}>
        <BoardTable symbols={symbols} visibleRange={INITIAL_WINDOW} />
      </RealtimeProvider>,
    );

    await new Promise((resolve) => setTimeout(resolve, BATCH_WINDOW_MS));
    const initialSubs = socket.sent.filter((frame) => frame.op === "sub").flatMap((frame) => frame.ch ?? []);
    expect(initialSubs).toHaveLength(INITIAL_SUB_COUNT);
    expect(initialSubs).toContain("q:SYM000");
    expect(initialSubs).toContain("q:SYM025");
    expect(initialSubs).not.toContain("q:SYM050");
    expect(screen.getAllByText("100.000").length).toBeGreaterThan(0);

    rerender(
      <RealtimeProvider client={client} store={store}>
        <BoardTable symbols={symbols} visibleRange={SCROLLED_WINDOW} />
      </RealtimeProvider>,
    );
    await new Promise((resolve) => setTimeout(resolve, BATCH_WINDOW_MS));
    const unsubs = socket.sent.filter((frame) => frame.op === "unsub").flatMap((frame) => frame.ch ?? []);
    expect(unsubs).toContain("q:SYM000");
    client.close();
  });

  it("renders top and bottom virtualizer spacer rows so a 100-row table maintains full scroll height", () => {
    const { store, symbols, client } = setupBoardHarness();
    const { container } = render(
      <RealtimeProvider client={client} store={store}>
        <BoardTable symbols={symbols} visibleRange={SCROLLED_WINDOW} />
      </RealtimeProvider>,
    );
    const spacerRows = container.querySelectorAll("tbody tr[data-spacer]");
    expect(spacerRows.length).toBeGreaterThan(0);
    client.close();
  });
});

describe("QuoteCell and SessionBadge", () => {
  it("flashes flash-up or flash-down on price change and clears on the next animation frame", () => {
    const raf = new RafRecorder();

    const { rerender } = render(
      <QuoteCell value={BASE_PX} formatted="100.000" colorClass="text-yellow-500" scheduleFrame={raf.schedule} />,
    );
    expect(screen.getByText("100.000").className).not.toContain("flash-up");

    rerender(
      <QuoteCell value={UP_PX} formatted="102.000" colorClass="text-green-600" scheduleFrame={raf.schedule} />,
    );
    expect(screen.getByText("102.000").className).toContain("flash-up");

    act(() => raf.flush());
    expect(screen.getByText("102.000").className).not.toContain("flash-up");

    rerender(
      <QuoteCell value={DOWN_PX} formatted="99.000" colorClass="text-red-600" scheduleFrame={raf.schedule} />,
    );
    expect(screen.getByText("99.000").className).toContain("flash-down");
  });

  it("renders SessionBadge with Vietnamese labels for CONT, BREAK, ATC, CLOSED and formatted delay", () => {
    const { rerender } = render(<SessionBadge phase="CONT" delayMs={DELAY_MS} />);
    expect(screen.getByText(/Liên tục/)).toBeDefined();
    expect(screen.getByText(/trễ 1,2 s/)).toBeDefined();

    rerender(<SessionBadge phase="BREAK" delayMs={0} />);
    expect(screen.getByText(/Nghỉ trưa/)).toBeDefined();

    rerender(<SessionBadge phase="ATC" delayMs={0} />);
    expect(screen.getByText(/ATC/)).toBeDefined();

    rerender(<SessionBadge phase="CLOSED" delayMs={0} />);
    expect(screen.getByText(/Đóng cửa/)).toBeDefined();
  });
});
