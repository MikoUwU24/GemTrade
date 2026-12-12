import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route } from "../auth/test-utils";

const QUOTES = route("GET", "/quotes?symbols=VNINDEX%2CVN30%2CHNXINDEX%2CUPCOMINDEX", () => ({ session: "closed", quotes: [] }));

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("shortcuts in the app shell (F-28)", () => {
  it("a letter opens the header search with that letter typed and focused", async () => {
    renderApp("/terms", [route("GET", "/auth/me", () => problem("UNAUTHENTICATED")), QUOTES]);
    const search = await screen.findByRole("combobox", { name: "Tìm mã" });
    fireEvent.keyDown(document.body, { key: "f" });
    await waitFor(() => expect((search as HTMLInputElement).value).toBe("F"));
    expect(document.activeElement).toBe(search);
  });
});
