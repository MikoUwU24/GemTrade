import {
  INTERNATIONAL_MARKETS,
  type InternationalMarket,
  isInternationalMarket,
  type Market,
  type Notification,
  type NotificationType,
} from "@gemtrade/contracts";

export interface NotificationLinks {
  readonly appOrigin: string;
  readonly unsubscribeUrl: string;
}

export interface RenderedMessage {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

interface NotificationCopy {
  readonly subject: string;
  readonly summary: string;
}

const TERMS_FOOTER =
  "GemTrade là công cụ học tập/giả lập, không phải khuyến nghị đầu tư và không giao dịch tiền thật.";

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value: string): string {
  return value.replaceAll(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

function readString(payload: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = payload[key];
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function formatAlertFired(payload: Readonly<Record<string, unknown>>): NotificationCopy {
  const symbol = readString(payload, "symbol");
  const condition = readString(payload, "condition") ?? readString(payload, "description");
  if (symbol !== null && condition !== null) {
    return {
      subject: `Cảnh báo ${symbol}: ${condition}`,
      summary: `Cảnh báo ${symbol} (${condition}) vừa được kích hoạt.`,
    };
  }
  if (symbol !== null) {
    return {
      subject: `Cảnh báo ${symbol}: đã kích hoạt`,
      summary: `Cảnh báo cho mã ${symbol} vừa được kích hoạt.`,
    };
  }
  return {
    subject: "Cảnh báo giá GemTrade đã kích hoạt",
    summary: "Một cảnh báo giá của bạn trên GemTrade vừa được kích hoạt.",
  };
}

function formatOrderFilled(payload: Readonly<Record<string, unknown>>): NotificationCopy {
  const symbol = readString(payload, "symbol") ?? "tài khoản";
  const side = readString(payload, "side");
  const quantity = readString(payload, "filledQty") ?? readString(payload, "quantity");
  const price = readString(payload, "avgPrice") ?? readString(payload, "price");
  const parts = [side, quantity, price === null ? null : `giá ${price}`].filter(
    (part): part is string => part !== null,
  );
  const detail = parts.length > 0 ? ` (${parts.join(", ")})` : "";
  return {
    subject: `Khớp lệnh ${symbol}`,
    summary: `Lệnh ${symbol}${detail} của bạn đã khớp trên GemTrade.`,
  };
}

function formatAlertExpired(payload: Readonly<Record<string, unknown>>): NotificationCopy {
  const symbol = readString(payload, "symbol");
  const label = symbol === null ? "Cảnh báo giá" : `Cảnh báo ${symbol}`;
  return { subject: `${label} đã hết hạn`, summary: `${label} trên GemTrade đã hết hạn.` };
}

function formatAlertDisabled(payload: Readonly<Record<string, unknown>>): NotificationCopy {
  const symbol = readString(payload, "symbol");
  const label = symbol === null ? "Cảnh báo giá" : `Cảnh báo ${symbol}`;
  return { subject: `${label} đã bị tắt`, summary: `${label} trên GemTrade đã bị tắt.` };
}

function formatMarginWarning(): NotificationCopy {
  return {
    subject: "Cảnh báo ký quỹ tài khoản GemTrade",
    summary: "Tỷ lệ ký quỹ tài khoản của bạn đang ở mức cảnh báo. Hãy kiểm tra vị thế ngay.",
  };
}

function formatMarginLiquidation(): NotificationCopy {
  return {
    subject: "Thanh lý bắt buộc vị thế ký quỹ GemTrade",
    summary: "Hệ thống đã thực hiện thanh lý bắt buộc vị thế do thiếu ký quỹ duy trì.",
  };
}

function formatFuturesSettled(payload: Readonly<Record<string, unknown>>): NotificationCopy {
  const symbol = readString(payload, "symbol");
  const suffix = symbol === null ? "" : ` ${symbol}`;
  return {
    subject: `Tất toán hợp đồng phái sinh${suffix}`,
    summary: `Hợp đồng phái sinh${suffix} của bạn đã được tất toán cuối ngày.`,
  };
}

function formatEmailLimitReached(payload: Readonly<Record<string, unknown>>): NotificationCopy {
  const limit = readString(payload, "limit");
  const limitNote = limit === null ? "" : ` (${limit} email/ngày)`;
  return {
    subject: "Đã đạt giới hạn email trong ngày trên GemTrade",
    summary: `Bạn đã đạt giới hạn gửi email trong ngày${limitNote}. Thông báo mới vẫn có trong ứng dụng.`,
  };
}

const SCREEN_PREVIEW_LIMIT = 5;

function readNonNegativeInt(payload: Readonly<Record<string, unknown>>, key: string): number {
  const value = payload[key];
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  return 0;
}

function readSymbolPreview(payload: Readonly<Record<string, unknown>>, key: string): string {
  const value = payload[key];
  if (!Array.isArray(value)) return "";
  const symbols = value
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .slice(0, SCREEN_PREVIEW_LIMIT);
  return symbols.length > 0 ? ` (${symbols.join(", ")})` : "";
}

function formatScreenChanged(payload: Readonly<Record<string, unknown>>): NotificationCopy {
  const name = readString(payload, "screenName");
  const label = name === null ? "Bộ lọc đã lưu" : `Bộ lọc "${name}"`;
  const enteredCount = readNonNegativeInt(payload, "enteredCount");
  const exitedCount = readNonNegativeInt(payload, "exitedCount");
  const enteredPreview = readSymbolPreview(payload, "entered");
  const exitedPreview = readSymbolPreview(payload, "exited");
  return {
    subject: `${label} có thay đổi`,
    summary: `${label} có ${String(enteredCount)} mã mới vào${enteredPreview} và ${String(exitedCount)} mã rời khỏi danh sách${exitedPreview}.`,
  };
}

function formatBacktestDone(payload: Readonly<Record<string, unknown>>): NotificationCopy {
  const status = readString(payload, "status");
  if (status === "failed") {
    return {
      subject: "Backtest thất bại trên GemTrade",
      summary: "Lần chạy backtest của bạn đã gặp lỗi. Mở GemTrade để xem chi tiết.",
    };
  }
  const tradeCount = readNonNegativeInt(payload, "tradeCount");
  const detail = tradeCount > 0 ? ` với ${String(tradeCount)} lệnh giao dịch` : "";
  return {
    subject: "Backtest đã hoàn thành trên GemTrade",
    summary: `Lần chạy backtest của bạn đã hoàn thành${detail}. Mở GemTrade để xem kết quả chi tiết.`,
  };
}

const VI_NUMBER = new Intl.NumberFormat("vi-VN");
const DECIMAL_BASE = 10;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;

const CONDITIONAL_KIND_LABELS: Readonly<Record<string, string>> = {
  stop_loss: "cắt lỗ",
  take_profit: "chốt lời",
};

/** Reasons a triggered conditional can fail with (placement codes from trading-store). */
const CONDITIONAL_REJECT_REASONS: Readonly<Record<string, string>> = {
  ORDER_POSITION_INSUFFICIENT: "không đủ cổ phiếu khả dụng để bán",
  ORDER_MARGIN_INSUFFICIENT: "tài sản ký quỹ không đủ cho lệnh mở vị thế này",
  ORDER_PRICE_OUT_OF_BAND: "giá đặt nằm ngoài biên độ trần/sàn của phiên",
  ORDER_PRICE_TICK_INVALID: "giá đặt không đúng bước giá",
  ORDER_PRICE_LIMITS_UNAVAILABLE: "chưa có giá tham chiếu của phiên",
  ORDER_SESSION_CLOSED: "thị trường không trong phiên khớp lệnh liên tục",
  ORDER_INSTRUMENT_NOT_TRADABLE: "mã không còn giao dịch",
  ACCOUNT_STATUS_INACTIVE: "tài khoản không còn hoạt động",
  SEASON_NOT_RUNNING: "mùa thi đấu không còn diễn ra",
  CONDITIONAL_ACCOUNT_KIND: "chỉ tài khoản cơ sở và phái sinh được dùng lệnh điều kiện",
  CONDITIONAL_POSITION_CLOSED: "vị thế đã đóng hoặc đảo chiều; lệnh điều kiện không được gửi",
};

function readPriceScale(payload: Readonly<Record<string, unknown>>): number {
  const value = payload.priceScale;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

function readPrice(payload: Readonly<Record<string, unknown>>, key: string, priceScale = 0): string | null {
  const value = payload[key];
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (priceScale <= 0) return VI_NUMBER.format(value);
  return new Intl.NumberFormat("vi-VN", {
    minimumFractionDigits: priceScale,
    maximumFractionDigits: priceScale,
  }).format(value / DECIMAL_BASE ** priceScale);
}

function conditionalSubjectLine(payload: Readonly<Record<string, unknown>>): {
  readonly symbol: string;
  readonly sideLabel: string;
  readonly kindLabel: string;
  readonly quantity: string;
  readonly trigger: string;
  readonly unit: string;
} {
  const priceScale = readPriceScale(payload);
  return {
    symbol: readString(payload, "symbol") ?? "mã",
    sideLabel: readString(payload, "side") === "buy" ? "mua" : "bán",
    kindLabel: CONDITIONAL_KIND_LABELS[readString(payload, "kind") ?? ""] ?? "điều kiện",
    quantity: readPrice(payload, "quantity") ?? "",
    trigger: readPrice(payload, "triggerPrice", priceScale) ?? "giá kích hoạt",
    unit: priceScale === 1 ? "hợp đồng" : "cổ phiếu",
  };
}

function formatConditionalTriggered(payload: Readonly<Record<string, unknown>>): NotificationCopy {
  const { symbol, sideLabel, kindLabel, quantity, trigger, unit } = conditionalSubjectLine(payload);
  const orderType = readString(payload, "orderType") ?? "LO";
  return {
    subject: `Lệnh điều kiện đã kích hoạt: ${symbol} ${sideLabel} ${quantity} @ ${trigger}`,
    summary: `Lệnh ${kindLabel} ${symbol} chạm giá ${trigger} và đã đặt lệnh ${sideLabel} ${quantity} ${unit} (${orderType}).`,
  };
}

function formatConditionalRejected(payload: Readonly<Record<string, unknown>>): NotificationCopy {
  const { symbol, kindLabel, trigger } = conditionalSubjectLine(payload);
  const code = readString(payload, "rejectCode");
  const reason = code === null ? "hệ thống từ chối lệnh" : (CONDITIONAL_REJECT_REASONS[code] ?? `hệ thống từ chối lệnh (${code})`);
  return {
    subject: `Lệnh điều kiện bị từ chối: ${symbol}`,
    summary: `Lệnh ${kindLabel} ${symbol} chạm giá ${trigger} nhưng không đặt được lệnh: ${reason}.`,
  };
}

function formatVnDate(isoDate: string | null): string | null {
  const match = isoDate === null ? null : ISO_DATE_PATTERN.exec(isoDate);
  return match === null ? null : `${match[3]!}/${match[2]!}/${match[1]!}`;
}

function formatCalendarEvent(payload: Readonly<Record<string, unknown>>): NotificationCopy {
  const title = readString(payload, "title") ?? "Sự kiện doanh nghiệp";
  const date = formatVnDate(readString(payload, "date"));
  const prefix = date === null ? "Lịch sự kiện" : `Lịch sự kiện ${date}`;
  return {
    subject: `${prefix}: ${title}`,
    summary: `${title}${date === null ? "" : ` vào phiên ${date}`}. Bạn đang nắm giữ mã này.`,
  };
}

/** Old payloads (S15) were US-only, so a missing or unknown market keeps the US wording. */
function degradedMarketName(payload: Readonly<Record<string, unknown>>): string {
  const market = payload.market;
  const known = typeof market === "string" && isInternationalMarket(market as Market);
  return INTERNATIONAL_MARKETS[known ? (market as InternationalMarket) : "us"].displayName;
}

function formatMarketDegraded(payload: Readonly<Record<string, unknown>>): NotificationCopy {
  const name = degradedMarketName(payload);
  return {
    subject: `Thị trường ${name} tạm ngừng nhận lệnh mới`,
    summary:
      `Nguồn giá ${name} mất kết nối từ 30 phút trở lên nên hệ thống tạm ngừng nhận lệnh mới. Lệnh đang chờ của bạn được giữ lại và khớp theo dữ liệu bù khi nguồn trở lại; nếu không lấy bù được dữ liệu, lệnh hết hiệu lực.`,
  };
}

/** BR-213: blog notifications stay in the app, so this text only satisfies the exhaustive map. */
function formatInAppOnly(): NotificationCopy {
  return { subject: "Thông báo blog", summary: "Bạn có thông báo mới về blog trong ứng dụng." };
}

const FORMATTERS: Readonly<Record<NotificationType, (payload: Readonly<Record<string, unknown>>) => NotificationCopy>> = {
  alert_fired: formatAlertFired,
  alert_expired: formatAlertExpired,
  alert_disabled: formatAlertDisabled,
  order_filled: formatOrderFilled,
  conditional_triggered: formatConditionalTriggered,
  conditional_rejected: formatConditionalRejected,
  calendar_event: formatCalendarEvent,
  market_degraded: formatMarketDegraded,
  blog_moderated: formatInAppOnly,
  blog_comment: formatInAppOnly,
  blog_reply: formatInAppOnly,
  margin_warning: formatMarginWarning,
  margin_liquidation: formatMarginLiquidation,
  futures_settled: formatFuturesSettled,
  email_limit_reached: formatEmailLimitReached,
  screen_changed: formatScreenChanged,
  backtest_done: formatBacktestDone,
};

function describeNotification(notification: Notification): NotificationCopy {
  return FORMATTERS[notification.type](notification.payload);
}

/** Renders a single notification into Vietnamese plain text and HTML email content with an unsubscribe link. */
export function renderNotification(notification: Notification, links: NotificationLinks): RenderedMessage {
  const copy = describeNotification(notification);
  const text = [
    copy.summary,
    "",
    `Xem chi tiết trên GemTrade: ${links.appOrigin}`,
    "",
    `Hủy nhận email loại này: ${links.unsubscribeUrl}`,
    "",
    "--",
    TERMS_FOOTER,
  ].join("\n");

  const safeOrigin = escapeHtml(links.appOrigin);
  const safeUnsubscribe = escapeHtml(links.unsubscribeUrl);
  const html = [
    `<p>${escapeHtml(copy.summary)}</p>`,
    `<p><a href="${safeOrigin}">Mở GemTrade</a></p>`,
    `<p style="color:#666;font-size:12px"><a href="${safeUnsubscribe}">Hủy nhận email loại này</a></p>`,
    `<hr><p style="color:#666;font-size:12px">${escapeHtml(TERMS_FOOTER)}</p>`,
  ].join("\n");

  return { subject: copy.subject, text, html };
}

/** Renders multiple notifications into a single Vietnamese digest email with an unsubscribe link. */
export function renderDigest(items: readonly Notification[], links: NotificationLinks): RenderedMessage {
  const subject = `GemTrade: ${String(items.length)} thông báo mới`;
  const copies = items.map(describeNotification);

  const textLines = copies.map((copy) => `- ${copy.subject}: ${copy.summary}`);
  const text = [
    `Bạn có ${String(items.length)} thông báo mới trên GemTrade:`,
    "",
    ...textLines,
    "",
    `Xem tất cả trên GemTrade: ${links.appOrigin}`,
    "",
    `Hủy nhận email loại này: ${links.unsubscribeUrl}`,
    "",
    "--",
    TERMS_FOOTER,
  ].join("\n");

  const htmlItems = copies.map((copy) => `<li><strong>${escapeHtml(copy.subject)}</strong>: ${escapeHtml(copy.summary)}</li>`);
  const safeOrigin = escapeHtml(links.appOrigin);
  const safeUnsubscribe = escapeHtml(links.unsubscribeUrl);
  const html = [
    `<p>Bạn có ${String(items.length)} thông báo mới trên GemTrade:</p>`,
    `<ul>${htmlItems.join("")}</ul>`,
    `<p><a href="${safeOrigin}">Mở GemTrade</a></p>`,
    `<p style="color:#666;font-size:12px"><a href="${safeUnsubscribe}">Hủy nhận email loại này</a></p>`,
    `<hr><p style="color:#666;font-size:12px">${escapeHtml(TERMS_FOOTER)}</p>`,
  ].join("\n");

  return { subject, text, html };
}
