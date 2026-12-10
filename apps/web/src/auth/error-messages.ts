import { BACKTEST_DAILY_RUNS, type ProblemCode } from "@gemtrade/contracts";
import { ApiError } from "../api/client";

export const GENERIC_ERROR_MESSAGE = "Đã có lỗi xảy ra, vui lòng thử lại.";

// Problem `detail` strings are English operator text; users only ever see these.
const PROBLEM_MESSAGES: Record<ProblemCode, string> = {
  VALIDATION_FAILED: "Thông tin không hợp lệ, vui lòng kiểm tra lại.",
  INSTRUMENT_NOT_FOUND: "Không tìm thấy mã.",
  NOT_FOUND: "Không tìm thấy dữ liệu.",
  INTERNAL: GENERIC_ERROR_MESSAGE,
  ORIGIN_MISMATCH: "Yêu cầu bị từ chối vì nguồn truy cập không hợp lệ.",
  UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.",
  EMAIL_NOT_VERIFIED: "Hãy xác thực email trước khi dùng tính năng này.",
  EMAIL_TAKEN: "Email này đã được đăng ký",
  EMAIL_ALREADY_VERIFIED: "Email đã được xác thực.",
  PASSWORD_TOO_SHORT: "Mật khẩu phải có ít nhất 10 ký tự",
  PASSWORD_TOO_COMMON: "Mật khẩu quá phổ biến",
  INVALID_CREDENTIALS: "Email hoặc mật khẩu không đúng",
  INVALID_PASSWORD: "Mật khẩu không đúng",
  LOGIN_LOCKED: "Sai quá 5 lần, thử lại sau 15 phút",
  ACCOUNT_DELETE_LOCKED: "Nhập sai mật khẩu quá nhiều lần, thử lại sau 15 phút",
  RESEND_TOO_SOON: "Vui lòng chờ 1 phút trước khi gửi lại email.",
  TOKEN_INVALID: "Liên kết không hợp lệ",
  TOKEN_USED: "Liên kết đã được sử dụng",
  TOKEN_EXPIRED: "Liên kết đã hết hạn",
  NICKNAME_CHANGE_TOO_SOON: "Biệt danh chỉ được đổi 1 lần trong 30 ngày.",
  SESSION_NOT_FOUND: "Không tìm thấy phiên đăng nhập.",
  WATCHLIST_LIMIT: "Đã đạt giới hạn danh sách theo dõi.",
  UNKNOWN_SYMBOL: "Mã không tồn tại.",
  PRECONDITION_REQUIRED: GENERIC_ERROR_MESSAGE,
  WATCHLIST_VERSION_CONFLICT: "Danh sách đã được thay đổi ở nơi khác",
  ORDER_SESSION_CLOSED: "Phiên giao dịch đã đóng.",
  ORDER_TYPE_PHASE_MISMATCH: "Loại lệnh không hợp lệ trong phiên hiện tại.",
  ORDER_PRICE_TICK_INVALID: "Giá đặt không đúng bước giá quy định.",
  ORDER_PRICE_OUT_OF_BAND: "Giá đặt nằm ngoài biên độ trần/sàn.",
  ORDER_QUANTITY_LOT_INVALID: "Khối lượng phải là bội số của lô giao dịch.",
  ORDER_CASH_INSUFFICIENT: "Số dư tiền khả dụng không đủ.",
  ORDER_POSITION_INSUFFICIENT: "Số lượng chứng khoán khả dụng không đủ.",
  ORDER_INSTRUMENT_NOT_TRADABLE: "Mã chứng khoán hiện không thể giao dịch.",
  ORDER_PRICE_LIMITS_UNAVAILABLE: "Chưa có giá tham chiếu/biên độ cho mã này.",
  ORDER_STATUS_NOT_CANCELLABLE: "Lệnh ở trạng thái không thể hủy.",
  ORDER_IDEMPOTENCY_KEY_REUSED: "Mã lệnh trùng lặp với nội dung khác.",
  ORDER_MARGIN_INSUFFICIENT: "Tài sản ký quỹ không đủ cho lệnh mở vị thế này.",
  ORDER_TYPE_NOT_SUPPORTED: "Loại lệnh này không áp dụng cho mã đã chọn.",
  ORDER_CONTRACT_UNRESOLVED: "Chưa có hợp đồng tương lai đang giao dịch cho mã này.",
  ACCOUNT_STATUS_INACTIVE: "Tài khoản giao dịch không ở trạng thái hoạt động.",
  ACCOUNT_RESET_TOO_SOON: "Tài khoản chỉ được đặt lại 1 lần trong 7 ngày.",
  ACCOUNT_LOCK_TIMEOUT: "Hệ thống đang bận, vui lòng thử lại sau vài giây.",
  JOB_ALREADY_RUNNING: GENERIC_ERROR_MESSAGE,
  ALERT_LIMIT: "Đã đạt giới hạn 50 cảnh báo đang hoạt động.",
  ALERT_NOT_FOUND: "Không tìm thấy cảnh báo.",
  ALERT_INSTRUMENT_INACTIVE: "Mã chứng khoán không còn ở trạng thái niêm yết.",
  ALERT_CONDITION_INVALID: "Điều kiện cảnh báo không hợp lệ.",
  ALERT_EXPIRED: "Cảnh báo đã hết hạn.",
  ALERT_STATUS_CONFLICT: "Không thể thay đổi trạng thái của cảnh báo này.",
  SCREENER_SNAPSHOT_MISSING: "Dữ liệu bộ lọc chưa sẵn sàng, vui lòng thử lại sau.",
  SCREEN_LIMIT_REACHED: "Đã đạt giới hạn 20 bộ lọc đã lưu.",
  SCREEN_NAME_TAKEN: "Tên bộ lọc này đã được sử dụng.",
  SCREEN_QUERY_INVALID: "Bộ lọc không còn hợp lệ.",
  PERFORMANCE_DATA_MISSING: "Dữ liệu hiệu suất chưa sẵn sàng, vui lòng thử lại sau.",
  BACKTEST_DAILY_LIMIT: `Bạn đã dùng hết ${String(BACKTEST_DAILY_RUNS)} lần backtest hôm nay`,
  BACKTEST_EMPTY_UNIVERSE: "Không có mã hợp lệ nào trong danh sách backtest đã chọn.",
  FORBIDDEN: "Bạn không có quyền thực hiện thao tác này.",
  ACCOUNT_NOT_RESETTABLE: "Tài khoản này không thể đặt lại.",
  SEASON_ALREADY_JOINED: "Bạn đã tham gia mùa giải này rồi.",
  SEASON_REGISTRATION_CLOSED: "Mùa giải đã đóng đăng ký.",
  SEASON_NOT_RUNNING: "Mùa giải hiện không trong thời gian giao dịch.",
  SEASON_LOCKED: "Không thể chỉnh sửa mùa giải đã bắt đầu hoặc đã kết thúc.",
  RATE_LIMITED: "Bạn thao tác quá nhanh, vui lòng thử lại sau.",
  CONDITIONAL_LIMIT_REACHED: "Đã đạt tối đa 50 lệnh điều kiện đang chờ. Hủy bớt trước khi đặt thêm.",
  CONDITIONAL_ACCOUNT_KIND: "Lệnh điều kiện chỉ dùng cho tài khoản cơ sở và lệnh mua.",
  CONDITIONAL_POSITION_INSUFFICIENT: "Số cổ phiếu đang giữ (kể cả chờ về) ít hơn khối lượng lệnh điều kiện.",
  CONDITIONAL_OCO_ORDER: "Giá cắt lỗ phải thấp hơn giá chốt lời.",
  CONDITIONAL_NOT_ACTIVE: "Lệnh điều kiện không còn ở trạng thái chờ.",
  CONDITIONAL_TICK_SIZE: "Giá kích hoạt hoặc giá đặt không đúng bước giá.",
  CALENDAR_RANGE_INVALID: "Khoảng ngày không hợp lệ (tối đa 62 ngày).",
};

/** Vietnamese text for a problem code stored in data (e.g. a rejected conditional order); null for unknown codes. */
export function messageForProblemCode(code: string): string | null {
  return Object.hasOwn(PROBLEM_MESSAGES, code) ? PROBLEM_MESSAGES[code as ProblemCode] : null;
}

export function messageForError(error: unknown): string {
  return error instanceof ApiError ? PROBLEM_MESSAGES[error.code] : GENERIC_ERROR_MESSAGE;
}
