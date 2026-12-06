import {
  ALERT_ISSUE_CODES,
  type CreateAlertRequest,
} from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";
import {
  createDefaultAlertForm,
  describeCondition,
  fromAlertToForm,
  messageForAlertIssue,
  parseViNumber,
  toCreateAlertPayload,
} from "./alert-form";

const PRICE_44500 = 44_500;
const FUTURES_PRICE = 1300.5;
const NEGATIVE_PCT = -2.5;
const DECIMAL_HALF = 0.5;
const COOLDOWN_600 = 600;
const SMA_PERIOD = 20;
const MACD_FAST = 12;
const MACD_SLOW = 26;
const MACD_SIGNAL = 9;

describe("parseViNumber", () => {
  it("parses vi-VN thousands, decimals, and negative numbers", () => {
    expect(parseViNumber("44.500")).toBe(PRICE_44500);
    expect(parseViNumber("1.300,5")).toBe(FUTURES_PRICE);
    expect(parseViNumber("-2,5")).toBe(NEGATIVE_PCT);
    expect(parseViNumber("0.500")).toBe(DECIMAL_HALF);
  });

  it("rejects empty and malformed numbers", () => {
    expect(parseViNumber("")).toBeNull();
    expect(parseViNumber("abc")).toBeNull();
    expect(parseViNumber("1.23.4")).toBeNull();
  });
});

describe("alert-form round-trip conversion", () => {
  it("round-trips a multi-clause alert payload through form state", () => {
    const original: CreateAlertRequest = {
      symbol: "FPT",
      timeframe: "1D",
      mode: "once_per_day",
      cooldownSec: COOLDOWN_600,
      note: "Vượt đỉnh ngắn hạn",
      condition: {
        all: [
          {
            left: { kind: "price" },
            op: ">=",
            right: { kind: "const", value: PRICE_44500 },
          },
          {
            left: { kind: "indicator", params: { id: "sma", n: SMA_PERIOD } },
            op: "crosses_above",
            right: {
              kind: "indicator",
              params: { id: "macd", fast: MACD_FAST, slow: MACD_SLOW, signal: MACD_SIGNAL },
              output: "signal",
            },
          },
        ],
      },
    };

    const form = fromAlertToForm(original);
    const converted = toCreateAlertPayload(form);

    expect(converted.ok).toBe(true);
    if (converted.ok) {
      expect(converted.payload).toEqual(original);
    }
  });
});

describe("alert-form vi-VN input parsing", () => {
  it("parses vi-VN numbers entered by users into numeric payload values", () => {
    const form = createDefaultAlertForm("fpt");
    const firstClause = form.clauses[0]!;
    const edited = {
      ...form,
      cooldownText: "1.200",
      clauses: [
        {
          ...firstClause,
          right: { ...firstClause.right, kind: "const" as const, constText: "44.500" },
        },
      ],
    };

    const converted = toCreateAlertPayload(edited);
    expect(converted.ok).toBe(true);
    if (converted.ok) {
      expect(converted.payload.symbol).toBe("FPT");
      expect(converted.payload.condition.all[0]?.right).toEqual({
        kind: "const",
        value: PRICE_44500,
      });
    }
  });
});

describe("messageForAlertIssue", () => {
  it("returns a specific Vietnamese message for CROSS_NEEDS_SERIES", () => {
    const message = messageForAlertIssue({ path: "all.0", code: "CROSS_NEEDS_SERIES" });
    expect(message).toContain("cắt");
    expect(message).not.toBe("Điều kiện cảnh báo không hợp lệ.");
  });

  it("covers every code in ALERT_ISSUE_CODES with a non-empty Vietnamese message", () => {
    for (const code of ALERT_ISSUE_CODES) {
      const message = messageForAlertIssue({ path: "all.0", code });
      expect(message.length).toBeGreaterThan(0);
    }
  });
});

describe("describeCondition", () => {
  it("formats clauses into readable Vietnamese", () => {
    const text = describeCondition({
      all: [
        { left: { kind: "price" }, op: ">=", right: { kind: "const", value: PRICE_44500 } },
        { left: { kind: "changePct" }, op: "<", right: { kind: "const", value: NEGATIVE_PCT } },
      ],
    });
    expect(text).toContain("Giá >= 44.500");
    expect(text).toContain("VÀ");
    expect(text).toContain("% Thay đổi < -2,5");
  });
});
