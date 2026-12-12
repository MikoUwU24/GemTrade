import type { Quote } from "@gemtrade/contracts";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMarketStore } from "../../realtime/market-store";
import { RealtimeProvider } from "../../realtime/RealtimeProvider";
import { createWsClient, FLUSH_INTERVAL_MS, type SocketLike } from "../../realtime/ws-client";
import { visibleWindow } from "./board-filters";
import { BoardTable } from "./BoardTable";
import { QuoteCell } from "./QuoteCell";
import { SessionBadge } from "./SessionBadge";

const BASE_PX = 100_000;
const CEIL_PX = 107_000;
const FLOOR_PX = 93_000;
const UP_PX = 102_000;
const DOWN_PX = 99_000;
const ROW_COUNT = 100;
const FLUSH_SLACK_MS = 50;
const BATCH_WINDOW_MS = FLUSH_INTERVAL_MS + FLUSH_SLACK_MS;
const DELAY_MS = 1200;
const SYMBOL_PAD_WIDTH = 3;
const INITIAL_END_INDEX = 5;
const INITIAL_WINDOW: readonly [number, number] = [0, INITIAL_END_INDEX];
const INITIAL_SUB_COUNT = 26;
const SCROLLED_START_INDEX = 50;
const SCROLLED_END_INDEX = 55;
const SCROLLED_WINDOW: readonly [number, number] = [SCROLLED_START_INDEX, SCROLLED_END_INDEX];
const FRAME_TIME_MS = 16;
const LARGE_ROW_COUNT = 400;
const SCROLL_STEP_ROWS = 3;
const SCROLL_STEP_MS = 16;
const VISIBLE_ROWS = 19;
const ONE_SECOND_MS = 1000;
const SERVER_COMMANDS_PER_SECOND = 20;
const SETTLE_MS = 2000;
// The budget is measured on fake timers; the wall-clock limit only has to survive a loaded full turbo run (0.7 s alone, 3 s in the web pool, more beside pytest).
const SCROLL_TEST_TIMEOUT_MS = 20_000;

interface SentFrame {
  readonly op: string;
  readonly ch?: readonly string[];
  readonly atMs: number;
}

class FakeSocket implements SocketLike {
  readyState = 1;
  readonly sent: SentFrame[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { readonly data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  send(data: string): void {
    this.sent.push({ ...(JSON.parse(data) as { readonly op: string; readonly ch?: readonly string[] }), atMs: Date.now() });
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

function setupBoardHarness(rowCount = ROW_COUNT) {
  const socket = new FakeSocket();
  const store = createMarketStore();
  const symbols = Array.from(
    { length: rowCount },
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

const NET_BUY = 12_300_000_000;
const NET_SELL = -950_000_000;
const FOREIGN_NET = new Map([["SYM000", NET_BUY], ["SYM001", NET_SELL]]);
const THREE_ROWS = 3;
const foreignNetOf = (symbol: string): number | undefined => FOREIGN_NET.get(symbol);

describe("BoardTable foreign net column (F-23, BR-126)", () => {
  it("is green for net buying, red for net selling and a dash when missing", () => {
    const { store, symbols, client } = setupBoardHarness(THREE_ROWS);
    const reported = vi.fn();
    render(
      <RealtimeProvider client={client} store={store}>
        <BoardTable symbols={symbols} visibleRange={INITIAL_WINDOW} foreignNetOf={foreignNetOf} onWindowChange={reported} />
      </RealtimeProvider>,
    );
    expect(screen.getByRole("columnheader", { name: "NN ròng" })).toBeTruthy();
    const cells = [...document.querySelectorAll('td[data-column="foreignNet"]')];
    expect(cells.map((cell) => cell.textContent)).toEqual(["12,3 tỷ", "-950 tr", "—"]);
    expect(cells.map((cell) => cell.className.includes("text-up"))).toEqual([true, false, false]);
    expect(cells.map((cell) => cell.className.includes("text-down"))).toEqual([false, true, false]);
    expect(reported).toHaveBeenLastCalledWith(symbols);
    client.close();
  });

  it("draws only the requested columns in the requested order", () => {
    const { store, symbols, client } = setupBoardHarness(1);
    render(
      <RealtimeProvider client={client} store={store}>
        <BoardTable symbols={symbols} visibleRange={INITIAL_WINDOW} columns={["symbol", "volume", "price"]} />
      </RealtimeProvider>,
    );
    expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).toEqual(["Mã", "Tổng KL", "Khớp"]);
    expect(document.querySelectorAll("tbody tr[data-symbol] td")).toHaveLength(THREE_ROWS);
    client.close();
  });
});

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

function maxCommandsInAnySecond(frames: readonly SentFrame[]): number {
  return Math.max(
    0,
    ...frames.map((frame) => frames.filter((other) => other.atMs >= frame.atMs && other.atMs < frame.atMs + ONE_SECOND_MS).length),
  );
}

function heldChannels(frames: readonly SentFrame[]): Set<string> {
  const held = new Set<string>();
  for (const frame of frames) {
    for (const channel of frame.ch ?? []) {
      if (frame.op === "sub") held.add(channel);
      if (frame.op === "unsub") held.delete(channel);
    }
  }
  return held;
}

describe("BoardTable scroll command budget (N-C1)", () => {
  it("scrolling through 400 rows stays under the server's 20 commands/s, never re-subs a held channel, and ends holding exactly the window", () => {
    vi.useFakeTimers();
    try {
      const { socket, store, symbols, client } = setupBoardHarness(LARGE_ROW_COUNT);
      const renderAt = (start: number) => (
        <RealtimeProvider client={client} store={store}>
          <BoardTable symbols={symbols} visibleRange={[start, start + VISIBLE_ROWS]} />
        </RealtimeProvider>
      );
      const { rerender } = render(renderAt(0));
      let start = 0;
      for (; start + VISIBLE_ROWS < LARGE_ROW_COUNT; start += SCROLL_STEP_ROWS) {
        rerender(renderAt(start));
        act(() => vi.advanceTimersByTime(SCROLL_STEP_MS));
      }
      act(() => vi.advanceTimersByTime(SETTLE_MS));

      const commands = socket.sent.filter((frame) => frame.op === "sub" || frame.op === "unsub");
      expect(maxCommandsInAnySecond(commands)).toBeLessThan(SERVER_COMMANDS_PER_SECOND);
      const held = new Set<string>();
      for (const frame of commands) {
        for (const channel of frame.ch ?? []) {
          if (frame.op === "sub") expect(held.has(channel)).toBe(false);
          if (frame.op === "sub") held.add(channel);
          else held.delete(channel);
        }
      }
      const lastStart = start - SCROLL_STEP_ROWS;
      const [from, to] = visibleWindow(lastStart, lastStart + VISIBLE_ROWS, LARGE_ROW_COUNT);
      const expected = new Set(symbols.slice(from, to + 1).map((symbol) => `q:${symbol}`));
      expect(heldChannels(commands)).toEqual(expected);
      client.close();
    } finally {
      vi.useRealTimers();
    }
  }, SCROLL_TEST_TIMEOUT_MS);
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
