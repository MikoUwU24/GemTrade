import type { ProblemCode } from "@gemtrade/contracts";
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
};

export function messageForError(error: unknown): string {
  return error instanceof ApiError ? PROBLEM_MESSAGES[error.code] : GENERIC_ERROR_MESSAGE;
}
