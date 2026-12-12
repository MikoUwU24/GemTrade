import { DAILY_TIMEFRAMES, INTRADAY_TIMEFRAMES, type Timeframe } from "@gemtrade/contracts";

const ORDERED_TIMEFRAMES: readonly Timeframe[] = [...INTRADAY_TIMEFRAMES, ...DAILY_TIMEFRAMES];

/** Digit keys 1…7 to the timeframes in display order: 1m 5m 15m 1h 1D 1W 1M. */
export const TIMEFRAME_KEYS: Readonly<Record<string, Timeframe>> = Object.fromEntries(
  ORDERED_TIMEFRAMES.map((timeframe, index) => [String(index + 1), timeframe]),
);

export const SHORTCUT_HELP: readonly { readonly keys: string; readonly where: string; readonly action: string }[] = [
  { keys: "A–Z", where: "Mọi trang", action: "Mở ô tìm mã với chữ cái vừa gõ" },
  { keys: "/", where: "Mọi trang", action: "Đưa con trỏ vào ô tìm mã" },
  { keys: `1–${String(ORDERED_TIMEFRAMES.length)}`, where: "Trang mã", action: `Khung thời gian ${ORDERED_TIMEFRAMES.join(" ")}` },
  { keys: "B / S", where: "Trang mã, khi đã đăng nhập", action: "Mở phiếu lệnh Mua / Bán" },
  { keys: "?", where: "Mọi trang", action: "Mở bảng phím tắt này" },
  { keys: "Esc", where: "Hộp thoại", action: "Đóng" },
];

export const BUY_SELL_SEARCH_HINT = "Trên trang mã, B và S mở phiếu lệnh; để tìm mã bắt đầu bằng B hoặc S, gõ / trước.";
