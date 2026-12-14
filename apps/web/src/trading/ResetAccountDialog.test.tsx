import type { AccountSummary } from "@gemtrade/contracts";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResetAccountDialog } from "./ResetAccountDialog";
import { ACCOUNT_ID, renderTrading } from "./trading-test-utils";

const LOCKED_ACCOUNT: AccountSummary = {
  id: ACCOUNT_ID,
  kind: "base",
  purpose: "personal",
  seasonId: null,
  status: "active",
  initialCash: 1_000_000_000,
  periodNo: 1,
  createdAt: "2027-03-01T00:00:00.000Z",
  closedAt: null,
  resetAvailableAt: "2027-03-14T06:59:00.000Z",
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-03-10T00:00:00.000Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ResetAccountDialog", () => {
  it("formats resetAvailableAt in VN time by default", () => {
    renderTrading(<ResetAccountDialog account={LOCKED_ACCOUNT} />, []);
    expect(screen.getByText("Có thể đặt lại từ 14/03/2027 13:59")).toBeTruthy();
  });

  it("formats resetAvailableAt in America/New_York across the 2027-03-14 DST change", () => {
    renderTrading(<ResetAccountDialog account={LOCKED_ACCOUNT} timeZone="America/New_York" />, []);
    expect(screen.getByText("Có thể đặt lại từ 14/03/2027 01:59")).toBeTruthy();
    cleanup();
    renderTrading(
      <ResetAccountDialog
        account={{ ...LOCKED_ACCOUNT, resetAvailableAt: "2027-03-14T07:01:00.000Z" }}
        timeZone="America/New_York"
      />,
      [],
    );
    expect(screen.getByText("Có thể đặt lại từ 14/03/2027 03:01")).toBeTruthy();
  });
});
