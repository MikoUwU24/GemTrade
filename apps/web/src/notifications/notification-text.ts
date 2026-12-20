import {
  INTERNATIONAL_MARKETS,
  type InternationalMarket,
  isInternationalMarket,
  type Market,
  type Notification,
  type NotificationType,
} from "@gemtrade/contracts";

import { messageForProblemCode } from "../auth/error-messages";
import { createScaledPriceFormatter } from "../lib/format-number";

export interface NotificationDisplay {
  readonly title: string;
  readonly body: string;
  readonly href: string;
}

const MAX_BADGE_COUNT = 99;
export const NEW_NOTIFICATION_TOAST = "Bạn có thông báo mới.";

const VN_TIME_ZONE = "Asia/Ho_Chi_Minh";
const FALLBACK_HREF = "/notifications";
const TRADE_HREF = "/trade";
const SCREENER_HREF = "/screener";
const BACKTEST_HREF = "/backtest";
const CALENDAR_HREF = "/calendar";
const MY_POSTS_HREF = "/my-posts";
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;
const CONDITIONAL_KIND_LABELS: Readonly<Record<string, string>> = {
  stop_loss: "cắt lỗ",
  take_profit: "chốt lời",
};

const VI_NUMBER_FORMATTER = new Intl.NumberFormat("vi-VN");
const ORDER_SIDE_LABELS: Readonly<Record<string, string>> = {
  buy: "Mua",
  sell: "Bán",
};

const VN_DATE_TIME_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: VN_TIME_ZONE,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

type Payload = Readonly<Record<string, unknown>>;

function readString(payload: Payload, key: string): string | null {
  const value = payload[key];
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function symbolHref(symbol: string | null): string {
  return symbol === null ? FALLBACK_HREF : `/symbol/${encodeURIComponent(symbol)}`;
}

function formatAlertFired(payload: Payload): NotificationDisplay {
  const symbol = readString(payload, "symbol");
  const condition = readString(payload, "condition") ?? readString(payload, "description");
  const href = symbolHref(symbol);
  if (symbol !== null && condition !== null) {
    return {
      title: `Cảnh báo ${symbol}: ${condition}`,
      body: `Cảnh báo ${symbol} (${condition}) vừa được kích hoạt.`,
      href,
    };
  }
  if (symbol !== null) {
    return {
      title: `Cảnh báo ${symbol}`,
      body: `Cảnh báo cho mã ${symbol} vừa được kích hoạt.`,
      href,
    };
  }
  return {
    title: "Cảnh báo giá đã kích hoạt",
    body: "Một cảnh báo giá của bạn vừa được kích hoạt.",
    href,
  };
}

function formatAlertExpired(payload: Payload): NotificationDisplay {
  const symbol = readString(payload, "symbol");
  const label = symbol === null ? "Cảnh báo giá" : `Cảnh báo ${symbol}`;
  return {
    title: `${label} đã hết hạn`,
    body: `${label} đã hết hạn.`,
    href: symbolHref(symbol),
  };
}

function formatAlertDisabled(payload: Payload): NotificationDisplay {
  const symbol = readString(payload, "symbol");
  const label = symbol === null ? "Cảnh báo giá" : `Cảnh báo ${symbol}`;
  return {
    title: `${label} đã bị tắt`,
    body: `${label} đã bị tắt.`,
    href: symbolHref(symbol),
  };
}

function formatOrderSide(raw: string | null): string | null {
  if (raw === null) return null;
  return ORDER_SIDE_LABELS[raw.toLowerCase()] ?? raw;
}

function readFormattedNumber(payload: Payload, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === "number" && Number.isFinite(value)) return VI_NUMBER_FORMATTER.format(value);
    if (typeof value === "string" && value.trim().length > 0) {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? VI_NUMBER_FORMATTER.format(parsed) : value.trim();
    }
  }
  return null;
}

function formatOrderFilled(payload: Payload): NotificationDisplay {
  const symbol = readString(payload, "symbol");
  const side = formatOrderSide(readString(payload, "side"));
  const quantity = readFormattedNumber(payload, ["filledQty", "quantity"]);
  const price = readFormattedNumber(payload, ["avgPrice", "price"]);
  const parts = [side, quantity, price === null ? null : `giá ${price}`].filter(
    (part): part is string => part !== null,
  );
  const detail = parts.length > 0 ? ` (${parts.join(", ")})` : "";
  const target = symbol ?? "tài khoản";
  return {
    title: symbol === null ? "Lệnh đã khớp" : `Khớp lệnh ${symbol}`,
    body: `Lệnh ${target}${detail} của bạn đã khớp.`,
    href: TRADE_HREF,
  };
}

function formatMarginWarning(): NotificationDisplay {
  return {
    title: "Cảnh báo ký quỹ",
    body: "Tỷ lệ ký quỹ tài khoản của bạn đang ở mức cảnh báo. Hãy kiểm tra vị thế ngay.",
    href: TRADE_HREF,
  };
}

function formatMarginLiquidation(): NotificationDisplay {
  return {
    title: "Thanh lý bắt buộc ký quỹ",
    body: "Hệ thống đã thực hiện thanh lý bắt buộc vị thế do thiếu ký quỹ duy trì.",
    href: TRADE_HREF,
  };
}

function formatFuturesSettled(payload: Payload): NotificationDisplay {
  const symbol = readString(payload, "symbol");
  const suffix = symbol === null ? "" : ` ${symbol}`;
  return {
    title: `Tất toán hợp đồng phái sinh${suffix}`,
    body: `Hợp đồng phái sinh${suffix} của bạn đã được tất toán cuối ngày.`,
    href: TRADE_HREF,
  };
}

function formatEmailLimitReached(payload: Payload): NotificationDisplay {
  const limit = readString(payload, "limit");
  const limitNote = limit === null ? "" : ` (${limit} email/ngày)`;
  return {
    title: "Đã đạt giới hạn email trong ngày",
    body: `Bạn đã đạt giới hạn gửi email trong ngày${limitNote}. Thông báo mới vẫn có trong ứng dụng.`,
    href: FALLBACK_HREF,
  };
}

function readCount(payload: Payload, key: string): number {
  const value = payload[key];
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  return 0;
}

function formatScreenChanged(payload: Payload): NotificationDisplay {
  const name = readString(payload, "screenName");
  const label = name === null ? "Bộ lọc đã lưu" : `Bộ lọc "${name}"`;
  const enteredCount = readCount(payload, "enteredCount");
  const exitedCount = readCount(payload, "exitedCount");
  return {
    title: `${label} có thay đổi`,
    body: `Có ${String(enteredCount)} mã mới vào và ${String(exitedCount)} mã rời khỏi danh sách.`,
    href: SCREENER_HREF,
  };
}

function formatBacktestDone(payload: Payload): NotificationDisplay {
  const status = readString(payload, "status");
  if (status === "failed") {
    return {
      title: "Backtest thất bại",
      body: "Lần chạy backtest của bạn gặp lỗi. Bấm để xem chi tiết.",
      href: BACKTEST_HREF,
    };
  }
  const tradeCount = readCount(payload, "tradeCount");
  const detail = tradeCount > 0 ? ` (${String(tradeCount)} lệnh)` : "";
  return {
    title: "Backtest đã hoàn thành",
    body: `Kết quả backtest của bạn đã sẵn sàng${detail}.`,
    href: BACKTEST_HREF,
  };
}

function readPriceScale(payload: Payload): number {
  const value = payload.priceScale;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

function formatConditionalTriggerPrice(payload: Payload, priceScale: number): string | null {
  if (priceScale <= 0) return readFormattedNumber(payload, ["triggerPrice"]);
  const raw = payload.triggerPrice;
  const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim().length > 0 ? Number(raw) : Number.NaN;
  return Number.isFinite(value) ? createScaledPriceFormatter(priceScale)(value) : readFormattedNumber(payload, ["triggerPrice"]);
}

function conditionalParts(payload: Payload) {
  const priceScale = readPriceScale(payload);
  return {
    symbol: readString(payload, "symbol") ?? "mã",
    sideLabel: readString(payload, "side") === "buy" ? "mua" : "bán",
    kindLabel: CONDITIONAL_KIND_LABELS[readString(payload, "kind") ?? ""] ?? "điều kiện",
    quantity: readFormattedNumber(payload, ["quantity"]) ?? "",
    trigger: formatConditionalTriggerPrice(payload, priceScale) ?? "giá kích hoạt",
    unit: priceScale === 1 ? "hợp đồng" : "cổ phiếu",
  };
}

function formatConditionalTriggered(payload: Payload): NotificationDisplay {
  const { symbol, sideLabel, kindLabel, quantity, trigger, unit } = conditionalParts(payload);
  const orderType = readString(payload, "orderType") ?? "LO";
  return {
    title: `Lệnh điều kiện đã kích hoạt: ${symbol} ${sideLabel} ${quantity} @ ${trigger}`,
    body: `Lệnh ${kindLabel} ${symbol} chạm giá ${trigger} và đã đặt lệnh ${sideLabel} ${quantity} ${unit} (${orderType}).`,
    href: TRADE_HREF,
  };
}

function formatConditionalRejected(payload: Payload): NotificationDisplay {
  const { symbol, kindLabel, trigger } = conditionalParts(payload);
  const code = readString(payload, "rejectCode");
  const reason = (code === null ? null : messageForProblemCode(code)) ?? "Hệ thống từ chối lệnh.";
  return {
    title: `Lệnh điều kiện bị từ chối: ${symbol}`,
    body: `Lệnh ${kindLabel} ${symbol} chạm giá ${trigger} nhưng không đặt được lệnh: ${reason}`,
    href: TRADE_HREF,
  };
}

function formatIsoDateVn(raw: string | null): string | null {
  const match = raw === null ? null : ISO_DATE_PATTERN.exec(raw);
  return match === null ? null : `${match[3]!}/${match[2]!}/${match[1]!}`;
}

function formatCalendarEvent(payload: Payload): NotificationDisplay {
  const title = readString(payload, "title") ?? "Sự kiện doanh nghiệp";
  const date = formatIsoDateVn(readString(payload, "date"));
  return {
    title: date === null ? `Lịch sự kiện: ${title}` : `Lịch sự kiện ${date}: ${title}`,
    body: `${title}${date === null ? "" : ` vào phiên ${date}`}. Bạn đang nắm giữ mã này.`,
    href: CALENDAR_HREF,
  };
}

/** Old payloads (S15) were US-only, so a missing or unknown market keeps the US wording. */
function degradedMarketName(payload: Readonly<Record<string, unknown>>): string {
  const market = payload.market;
  const known = typeof market === "string" && isInternationalMarket(market as Market);
  return INTERNATIONAL_MARKETS[known ? (market as InternationalMarket) : "us"].displayName;
}

function formatMarketDegraded(payload: Payload): NotificationDisplay {
  const name = degradedMarketName(payload);
  return {
    title: `Thị trường ${name} tạm ngừng nhận lệnh mới`,
    body: `Nguồn giá ${name} mất kết nối từ 30 phút trở lên. Lệnh đang chờ của bạn được giữ lại và khớp theo dữ liệu bù khi nguồn trở lại; không lấy bù được thì lệnh hết hiệu lực.`,
    href: TRADE_HREF,
  };
}

function blogPostHref(payload: Payload): string {
  const slug = readString(payload, "postSlug");
  return slug === null ? FALLBACK_HREF : `/blog/${encodeURIComponent(slug)}`;
}

function blogPostLabel(payload: Payload): string {
  const title = readString(payload, "postTitle");
  return title === null ? "Bài viết của bạn" : `Bài "${title}"`;
}

function formatBlogComment(payload: Payload): NotificationDisplay {
  return {
    title: "Bài viết có bình luận mới",
    body: `${blogPostLabel(payload)} vừa có bình luận mới.`,
    href: blogPostHref(payload),
  };
}

function formatBlogReply(payload: Payload): NotificationDisplay {
  return {
    title: "Bình luận của bạn có trả lời",
    body: `${blogPostLabel(payload)}: có người vừa trả lời bình luận của bạn.`,
    href: blogPostHref(payload),
  };
}

function formatBlogModerated(payload: Payload): NotificationDisplay {
  const label = blogPostLabel(payload);
  const reason = readString(payload, "reason");
  switch (readString(payload, "outcome")) {
    case "restored": {
      return { title: "Bài viết đã được khôi phục", body: `${label} đã hiển thị trở lại.`, href: blogPostHref(payload) };
    }
    case "auto_hidden": {
      return { title: "Bài viết tạm bị ẩn", body: `${label} bị nhiều người báo cáo và đang chờ quản trị viên xem xét.`, href: MY_POSTS_HREF };
    }
    default: {
      return { title: "Bài viết đã bị gỡ", body: `${label} đã bị gỡ${reason === null ? "" : `: ${reason}`}.`, href: MY_POSTS_HREF };
    }
  }
}

const FORMATTERS: Readonly<Record<NotificationType, (payload: Payload) => NotificationDisplay>> = {
  alert_fired: formatAlertFired,
  alert_expired: formatAlertExpired,
  alert_disabled: formatAlertDisabled,
  order_filled: formatOrderFilled,
  conditional_triggered: formatConditionalTriggered,
  conditional_rejected: formatConditionalRejected,
  calendar_event: formatCalendarEvent,
  market_degraded: formatMarketDegraded,
  margin_warning: formatMarginWarning,
  margin_liquidation: formatMarginLiquidation,
  futures_settled: formatFuturesSettled,
  email_limit_reached: formatEmailLimitReached,
  screen_changed: formatScreenChanged,
  backtest_done: formatBacktestDone,
  blog_moderated: formatBlogModerated,
  blog_comment: formatBlogComment,
  blog_reply: formatBlogReply,
};

export function formatNotification(notification: Pick<Notification, "type" | "payload">): NotificationDisplay {
  return FORMATTERS[notification.type](notification.payload);
}

export function formatUnreadBadge(count: number): string | null {
  if (count <= 0) return null;
  if (count > MAX_BADGE_COUNT) return `${MAX_BADGE_COUNT}+`;
  return String(count);
}

/** Formats an ISO-8601 datetime string in Vietnam time (Asia/Ho_Chi_Minh) as `dd/MM/yyyy HH:mm`. */
export function formatVnDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const parts = VN_DATE_TIME_FORMATTER.formatToParts(date);
  const byType = new Map(parts.map((part) => [part.type, part.value]));
  const day = byType.get("day") ?? "00";
  const month = byType.get("month") ?? "00";
  const year = byType.get("year") ?? "0000";
  const hour = byType.get("hour") ?? "00";
  const minute = byType.get("minute") ?? "00";
  return `${day}/${month}/${year} ${hour}:${minute}`;
}
