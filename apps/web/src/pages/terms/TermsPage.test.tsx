import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderApp, route } from "../../auth/test-utils";

const ME_PATH = "/auth/me";
const BR07_DISCLAIMER =
  "GemTrade là công cụ học tập/giả lập, không phải khuyến nghị đầu tư và không giao dịch tiền thật.";
const notSignedIn = route("GET", ME_PATH, () => problem("UNAUTHENTICATED"));

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("TermsPage and terms navigation", () => {
  it("renders the BR-07 educational/simulation disclaimer on /terms", async () => {
    renderApp("/terms", [notSignedIn]);

    expect(await screen.findByRole("heading", { name: "Điều khoản sử dụng" })).toBeTruthy();
    const matches = screen.getAllByText(BR07_DISCLAIMER);
    expect(matches.length).toBeGreaterThanOrEqual(1);
  });

  it("links to /terms from RegisterPage while preserving the accept-terms label", async () => {
    renderApp("/register", [notSignedIn]);

    expect(await screen.findByLabelText("Tôi đồng ý với điều khoản sử dụng")).toBeTruthy();
    const links = screen.getAllByRole("link", { name: /điều khoản/i });
    expect(links.some((link) => link.getAttribute("href") === "/terms")).toBe(true);
    const registerTermsLink = screen.getByRole("link", { name: "Xem điều khoản" });
    expect(registerTermsLink.getAttribute("href")).toBe("/terms");
  });

  it("links to /terms from the app footer on public pages", async () => {
    renderApp("/login", [notSignedIn]);

    const footer = await screen.findByRole("contentinfo");
    const termsLink = footer.querySelector('a[href="/terms"]');
    expect(termsLink).not.toBeNull();
  });
});
