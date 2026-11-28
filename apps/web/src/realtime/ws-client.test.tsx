import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiProvider } from "../api/context";
import { createFakeClient, route } from "../auth/test-utils";
import { LIST_ID, makeWatchlist } from "../watchlist/watchlist-test-utils";
import { useWatchlists } from "../watchlist/use-watchlists";
import { createMarketStore } from "./market-store";
import { RealtimeProvider } from "./RealtimeProvider";
import { useQuote } from "./use-quote";
import { createWsClient, FLUSH_INTERVAL_MS, STABLE_CONNECTION_MS, type SocketLike } from "./ws-client";

const BATCH_WINDOW_MS = FLUSH_INTERVAL_MS;
const PING_INTERVAL_MS = 25_000;
const RECONNECT_WAIT_MS = 1000;
const BASE_PX = 125_000;
const REFETCHED_COUNT = 2;
const EXPECTED_SOCKETS_AFTER_RECONNECT = 2;
const MID_RANDOM = 0.5;
const FIRST_BACKOFF_MS = 250;
const SECOND_BACKOFF_MS = 500;
const CAPPED_CHANNEL_COUNT = 30;
const EVICTED_COUNT = 20;
const SYMBOL_PAD_WIDTH = 2;

class FakeWebSocket implements SocketLike {
  readyState = 0;
  readonly sent: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { readonly data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  receive(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  drop(): void {
    this.readyState = 3;
    this.onclose?.();
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

function QuoteReader({ symbol }: { readonly symbol: string }) {
  const quote = useQuote(symbol);
  return <span>{quote?.px ?? 0}</span>;
}

function createHarness(
  client: ReturnType<typeof createWsClient>,
  store: ReturnType<typeof createMarketStore>,
) {
  let toggleFunction: (a: boolean, b: boolean) => void = () => undefined;
  function Harness() {
    const [showA, setShowA] = useState(true);
    const [showB, setShowB] = useState(true);
    useEffect(() => {
      toggleFunction = (a, b) => {
        setShowA(a);
        setShowB(b);
      };
    }, []);
    return (
      <RealtimeProvider client={client} store={store}>
        {showA && <QuoteReader symbol="FPT" />}
        {showB && <QuoteReader symbol="FPT" />}
      </RealtimeProvider>
    );
  }
  return { Harness, toggle: (a: boolean, b: boolean) => toggleFunction(a, b) };
}

function createTestClient() {
  const sockets: FakeWebSocket[] = [];
  const store = createMarketStore();
  const client = createWsClient({
    url: "ws://localhost/ws?v=1",
    socketFactory: () => {
      const socket = new FakeWebSocket();
      sockets.push(socket);
      return socket;
    },
    clock: () => Date.now(),
    random: () => MID_RANDOM,
    store,
  });
  return { sockets, store, client };
}

describe("WsClient channel ref-counting and reconnect", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("ref-counts channels across components, batches sub/unsub per 200 ms flush, pings every 25 s, and resubscribes on reconnect", () => {
    const { sockets, store, client } = createTestClient();
    const { Harness, toggle } = createHarness(client, store);
    render(<Harness />);

    const firstSocket = sockets[0];
    if (!firstSocket) throw new Error("Expected initial socket");
    act(() => {
      firstSocket.open();
      vi.advanceTimersByTime(BATCH_WINDOW_MS);
      vi.advanceTimersByTime(PING_INTERVAL_MS);
    });
    expect(firstSocket.sent.filter((message) => message["op"] === "sub")).toEqual([{ op: "sub", ch: ["q:FPT"] }]);
    expect(firstSocket.sent.some((message) => message["op"] === "ping")).toBe(true);

    act(() => toggle(true, false));
    act(() => vi.advanceTimersByTime(BATCH_WINDOW_MS));
    expect(firstSocket.sent.filter((message) => message["op"] === "unsub")).toEqual([]);

    act(() => {
      firstSocket.drop();
      vi.advanceTimersByTime(RECONNECT_WAIT_MS);
    });
    expect(sockets).toHaveLength(EXPECTED_SOCKETS_AFTER_RECONNECT);
    const secondSocket = sockets[1];
    if (!secondSocket) throw new Error("Expected reconnect socket");
    act(() => {
      secondSocket.open();
      vi.advanceTimersByTime(BATCH_WINDOW_MS);
    });
    expect(secondSocket.sent.filter((message) => message["op"] === "sub")).toEqual([{ op: "sub", ch: ["q:FPT"] }]);

    act(() => toggle(false, false));
    act(() => vi.advanceTimersByTime(BATCH_WINDOW_MS));
    expect(secondSocket.sent.filter((message) => message["op"] === "unsub")).toEqual([{ op: "unsub", ch: ["q:FPT"] }]);
    client.close();
  });
});

describe("WsClient watchlist invalidation", () => {
  it("invalidates watchlists when receiving evt watchlist_changed", async () => {
    const sockets: FakeWebSocket[] = [];
    const store = createMarketStore();
    const wsClient = createWsClient({
      url: "ws://localhost/ws?v=1",
      socketFactory: () => {
        const socket = new FakeWebSocket();
        sockets.push(socket);
        return socket;
      },
      clock: () => Date.now(),
      random: () => MID_RANDOM,
      store,
    });
    let listCalls = 0;
    const fakeApi = createFakeClient([
      route("GET", "/watchlists", () => {
        listCalls += 1;
        return { watchlists: [makeWatchlist({ price: BASE_PX } as never)] };
      }),
    ]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    renderHook(() => useWatchlists(), {
      wrapper: ({ children }) => (
        <ApiProvider client={fakeApi.client}>
          <QueryClientProvider client={queryClient}>
            <RealtimeProvider client={wsClient} store={store}>
              {children}
            </RealtimeProvider>
          </QueryClientProvider>
        </ApiProvider>
      ),
    });

    await waitFor(() => expect(listCalls).toBe(1));
    const socket = sockets[0];
    if (!socket) throw new Error("Expected socket");
    act(() => {
      socket.open();
      socket.receive({ t: "evt", kind: "watchlist_changed", id: LIST_ID });
    });

    await waitFor(() => expect(listCalls).toBe(REFETCHED_COUNT));
    wsClient.close();
  });
});

describe("WsClient explicit reconnect", () => {
  it("reconnect() closes the current socket and opens a new one preserving active channel subscriptions", () => {
    vi.useFakeTimers();
    try {
      const { sockets, client } = createTestClient();
      const unsub = client.subscribe(["q:FPT"]);
      const firstSocket = sockets[0];
      if (!firstSocket) throw new Error("Expected initial socket");
      act(() => {
        firstSocket.open();
        vi.advanceTimersByTime(BATCH_WINDOW_MS);
      });
      expect(firstSocket.sent.filter((message) => message["op"] === "sub")).toEqual([{ op: "sub", ch: ["q:FPT"] }]);

      act(() => {
        client.reconnect();
      });
      expect(sockets).toHaveLength(EXPECTED_SOCKETS_AFTER_RECONNECT);
      const secondSocket = sockets[1];
      if (!secondSocket) throw new Error("Expected reconnected socket");
      act(() => {
        secondSocket.open();
        vi.advanceTimersByTime(BATCH_WINDOW_MS);
      });
      expect(secondSocket.sent.filter((message) => message["op"] === "sub")).toEqual([{ op: "sub", ch: ["q:FPT"] }]);
      unsub();
      client.close();
    } finally {
      vi.useRealTimers();
    }
  });
});

function sentOps(socket: FakeWebSocket, op: string) {
  return socket.sent.filter((message) => message["op"] === op);
}

describe("WsClient err rate_limited (N-C1)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("re-sends the refused sub and unsub after err rate_limited, with growing backoff", () => {
    const { sockets, client } = createTestClient();
    const release = client.subscribe(["q:FPT"]);
    const socket = sockets[0];
    if (!socket) throw new Error("Expected socket");
    act(() => {
      socket.open();
      vi.advanceTimersByTime(BATCH_WINDOW_MS);
    });
    expect(sentOps(socket, "sub")).toEqual([{ op: "sub", ch: ["q:FPT"] }]);

    act(() => socket.receive({ t: "err", code: "rate_limited" }));
    act(() => vi.advanceTimersByTime(FIRST_BACKOFF_MS));
    expect(sentOps(socket, "sub")).toEqual([
      { op: "sub", ch: ["q:FPT"] },
      { op: "sub", ch: ["q:FPT"] },
    ]);

    release();
    act(() => vi.advanceTimersByTime(BATCH_WINDOW_MS));
    expect(sentOps(socket, "unsub")).toEqual([{ op: "unsub", ch: ["q:FPT"] }]);
    act(() => socket.receive({ t: "err", code: "rate_limited" }));
    act(() => vi.advanceTimersByTime(SECOND_BACKOFF_MS));
    expect(sentOps(socket, "unsub")).toEqual([
      { op: "unsub", ch: ["q:FPT"] },
      { op: "unsub", ch: ["q:FPT"] },
    ]);
    expect(sentOps(socket, "sub")).toHaveLength(REFETCHED_COUNT);
    client.close();
  });
});

describe("WsClient err too_many_channels (N-C1)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function quoteChannels(prefix: string): string[] {
    return Array.from(
      { length: CAPPED_CHANNEL_COUNT },
      (_unused, index) => `q:${prefix}${String(index).padStart(SYMBOL_PAD_WIDTH, "0")}`,
    );
  }

  it("unsubscribes the 20 oldest quote channels to free server slots, then gets the full budget back for new channels", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { sockets, client } = createTestClient();
    const socket = sockets[0];
    if (!socket) throw new Error("Expected socket");
    const first = quoteChannels("S");
    const releaseFirst = client.subscribe(first);
    act(() => {
      socket.open();
      socket.receive({ t: "hello", sid: "s", server_ts: 0, session: "CLOSED", limits: { max_ch: CAPPED_CHANNEL_COUNT } });
      vi.advanceTimersByTime(BATCH_WINDOW_MS);
    });
    act(() => socket.receive({ t: "err", code: "too_many_channels", msg: "1 rejected: q:S29" }));
    act(() => vi.advanceTimersByTime(FIRST_BACKOFF_MS));

    expect(sentOps(socket, "unsub").at(-1)?.["ch"]).toEqual(first.slice(0, EVICTED_COUNT));
    expect(sentOps(socket, "sub").at(-1)?.["ch"]).toEqual(first.slice(EVICTED_COUNT));
    expect(warn).toHaveBeenCalled();

    releaseFirst();
    const second = quoteChannels("T");
    const releaseSecond = client.subscribe(second);
    act(() => vi.advanceTimersByTime(BATCH_WINDOW_MS));
    expect(sentOps(socket, "unsub").at(-1)?.["ch"]).toEqual(first.slice(EVICTED_COUNT));
    expect(sentOps(socket, "sub").at(-1)?.["ch"]).toEqual(second);

    releaseSecond();
    warn.mockRestore();
    client.close();
  });
});

describe("WsClient keeps a superset of server-held channels (R-3)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("still unsubscribes a channel whose sub may have been accepted before rate_limited, once it is no longer wanted", () => {
    const { sockets, client } = createTestClient();
    const socket = sockets[0];
    if (!socket) throw new Error("Expected socket");
    const release = client.subscribe(["q:FPT"]);
    act(() => {
      socket.open();
      vi.advanceTimersByTime(BATCH_WINDOW_MS);
    });
    act(() => socket.receive({ t: "err", code: "rate_limited" }));
    release();
    act(() => vi.advanceTimersByTime(FIRST_BACKOFF_MS));
    expect(sentOps(socket, "unsub")).toEqual([{ op: "unsub", ch: ["q:FPT"] }]);
    expect(sentOps(socket, "sub")).toEqual([{ op: "sub", ch: ["q:FPT"] }]);
    client.close();
  });
});

describe("WsClient reconnect backoff (R-2)", () => {
  const SHORT_LIFE_MS = 1000;
  const HELLO = { t: "hello", sid: "s", server_ts: 0, session: "CLOSED", limits: { max_ch: 200 } };

  interface Step {
    readonly hello: boolean;
    readonly openForMs: number;
    readonly expectedDelayMs: number;
  }

  // Each step: the newest socket opens, maybe says hello, lives `openForMs`, then the server closes it.
  const STEPS: readonly Step[] = [
    { hello: false, openForMs: 0, expectedDelayMs: 1000 },
    { hello: false, openForMs: 0, expectedDelayMs: 2000 },
    { hello: true, openForMs: SHORT_LIFE_MS, expectedDelayMs: 4000 },
    { hello: true, openForMs: STABLE_CONNECTION_MS, expectedDelayMs: 1000 },
  ];

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps escalating while the server closes right after the upgrade, and resets only after hello + 5 s open", () => {
    const { sockets, client } = createTestClient();
    for (const step of STEPS) {
      const before = sockets.length;
      const socket = sockets.at(-1);
      if (!socket) throw new Error("Expected a socket");
      act(() => {
        socket.open();
        if (step.hello) socket.receive(HELLO);
        vi.advanceTimersByTime(step.openForMs);
        socket.drop();
        vi.advanceTimersByTime(step.expectedDelayMs - 1);
      });
      expect(sockets).toHaveLength(before);
      act(() => vi.advanceTimersByTime(1));
      expect(sockets).toHaveLength(before + 1);
    }
    client.close();
  });
});
