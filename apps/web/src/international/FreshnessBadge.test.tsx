import type { Freshness } from "@gemtrade/contracts";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { formatMoney } from "../format/money";
import { canRenderFreshPrice, FreshnessBadge, FreshPrice } from "./FreshnessBadge";

const SAMPLE_PRICE_MINOR = 33_865;
const SAMPLE_AS_OF = "2026-06-15T19:30:00Z";
const NOW_22_MIN_LATER = new Date("2026-06-15T19:52:10Z");
const NOW_20_SEC_LATER = new Date("2026-06-15T19:30:20Z");
const NOW_2_HOURS_LATER = new Date("2026-06-15T21:30:00Z");
const formatUsd = (price: number) => formatMoney(price, "USD");

afterEach(cleanup);

describe("FreshnessBadge", () => {
  it("renders Realtime for realtime freshness", () => {
    const freshness: Freshness = { class: "realtime", asOf: SAMPLE_AS_OF };
    render(<FreshnessBadge freshness={freshness} />);
    expect(screen.getByText("Realtime")).toBeTruthy();
  });

  it("states the measured age of a delayed price with its clock time in ET (BR-174)", () => {
    // 2026-06-15T19:30:00Z is 15:30 America/New_York (EDT, UTC-4).
    const freshness: Freshness = { class: "delayed", asOf: SAMPLE_AS_OF };
    render(<FreshnessBadge freshness={freshness} market="us" now={NOW_22_MIN_LATER} />);
    expect(screen.getByText("Trễ ~22 phút · giá lúc 15:30 (ET)")).toBeTruthy();
  });

  it("never shows less than one minute of delay", () => {
    const freshness: Freshness = { class: "delayed", asOf: SAMPLE_AS_OF };
    render(<FreshnessBadge freshness={freshness} market="us" now={NOW_20_SEC_LATER} />);
    expect(screen.getByText("Trễ ~1 phút · giá lúc 15:30 (ET)")).toBeTruthy();
  });

  it("drops the minute count once the price is an hour old (closed market, weekend)", () => {
    const freshness: Freshness = { class: "delayed", asOf: SAMPLE_AS_OF };
    render(<FreshnessBadge freshness={freshness} market="us" now={NOW_2_HOURS_LATER} />);
    expect(screen.getByText("Trễ · giá lúc 15:30 (ET)")).toBeTruthy();
  });

  it("formats midnight in ET as 00:00 instead of 24:00", () => {
    // 2026-01-15T05:00:00Z is 00:00 America/New_York (EST, UTC-5).
    const freshness: Freshness = { class: "delayed", asOf: "2026-01-15T05:00:00Z" };
    render(<FreshnessBadge freshness={freshness} market="us" now={new Date("2026-01-15T05:16:00Z")} />);
    expect(screen.getByText("Trễ ~16 phút · giá lúc 00:00 (ET)")).toBeTruthy();
  });

  it("formats delayed time in VN timezone when market is vn", () => {
    // 2026-06-15T07:30:00Z is 14:30 Asia/Ho_Chi_Minh (UTC+7).
    const freshness: Freshness = { class: "delayed", asOf: "2026-06-15T07:30:00Z" };
    render(<FreshnessBadge freshness={freshness} market="vn" now={new Date("2026-06-15T07:45:00Z")} />);
    expect(screen.getByText("Trễ ~15 phút · giá lúc 14:30 (VN)")).toBeTruthy();
  });

  it("renders Mất dữ liệu for lost freshness", () => {
    const freshness: Freshness = { class: "lost", asOf: SAMPLE_AS_OF };
    render(<FreshnessBadge freshness={freshness} />);
    expect(screen.getByText("Mất dữ liệu")).toBeTruthy();
  });

  it("renders nothing when freshness is missing", () => {
    const { container } = render(<FreshnessBadge freshness={null} />);
    expect(container.firstChild).toBeNull();
  });
});

describe("FreshPrice (BR-174)", () => {
  it("never renders the numeric price when freshness is missing", () => {
    const formatted = formatUsd(SAMPLE_PRICE_MINOR);
    const { container } = render(<FreshPrice price={SAMPLE_PRICE_MINOR} freshness={null} formatPrice={formatUsd} />);
    expect(container.textContent).toBe("—");
    expect(container.textContent).not.toContain("338");
    expect(container.textContent).not.toContain(formatted);
    expect(canRenderFreshPrice(null)).toBe(false);
    expect(canRenderFreshPrice(undefined)).toBe(false);
  });

  it("never renders the numeric price when freshness is lost", () => {
    const freshness: Freshness = { class: "lost", asOf: SAMPLE_AS_OF };
    const { container } = render(
      <FreshPrice price={SAMPLE_PRICE_MINOR} freshness={freshness} formatPrice={formatUsd} />,
    );
    expect(container.textContent).toBe("—");
    expect(canRenderFreshPrice(freshness)).toBe(false);
  });

  it("renders placeholder when price is null even if freshness is present", () => {
    const freshness: Freshness = { class: "realtime", asOf: SAMPLE_AS_OF };
    const { container } = render(<FreshPrice price={null} freshness={freshness} formatPrice={formatUsd} />);
    expect(container.textContent).toBe("—");
  });

  it("renders formatted price when freshness is realtime or delayed and price is present", () => {
    const freshness: Freshness = { class: "delayed", asOf: SAMPLE_AS_OF };
    const formatted = formatUsd(SAMPLE_PRICE_MINOR);
    const { container } = render(
      <FreshPrice price={SAMPLE_PRICE_MINOR} freshness={freshness} formatPrice={formatUsd} />,
    );
    expect(container.textContent).toBe(formatted);
    expect(canRenderFreshPrice(freshness)).toBe(true);
  });
});
