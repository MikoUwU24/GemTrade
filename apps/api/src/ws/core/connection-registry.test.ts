import { describe, expect, it } from "vitest";

import { ChannelReferenceCounter, ConnectionRegistry } from "./connection-registry.js";

const MAX_CONNECTIONS = 5;

describe("ConnectionRegistry and ChannelReferenceCounter", () => {
  it("allows up to 5 connections per key, rejects the 6th, and frees a slot on close", () => {
    const registry = new ConnectionRegistry();
    for (let index = 0; index < MAX_CONNECTIONS; index += 1) {
      expect(registry.tryOpen("user:1")).toBe(true);
    }
    expect(registry.tryOpen("user:1")).toBe(false);
    expect(registry.tryOpen("user:2")).toBe(true);

    registry.close("user:1");
    expect(registry.tryOpen("user:1")).toBe(true);
  });

  it("returns true on first acquire and true only on the final release when ref count hits 0", () => {
    const counter = new ChannelReferenceCounter();
    expect(counter.acquire("q:FPT")).toBe(true);
    expect(counter.acquire("q:FPT")).toBe(false);
    expect(counter.release("q:FPT")).toBe(false);
    expect(counter.release("q:FPT")).toBe(true);
    expect(counter.release("q:FPT")).toBe(false);
  });
});
