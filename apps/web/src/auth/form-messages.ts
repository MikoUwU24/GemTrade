import { NICKNAME_MAX_LENGTH, NICKNAME_MIN_LENGTH, PASSWORD_MIN_LENGTH } from "@gemtrade/contracts";

interface IssueLike {
  readonly code: string;
  readonly path?: readonly PropertyKey[];
  readonly minimum?: number | bigint;
}

const FIELD_MESSAGES: Record<string, string> = {
  email: "Email không hợp lệ",
  nickname: `Biệt danh phải từ ${NICKNAME_MIN_LENGTH} đến ${NICKNAME_MAX_LENGTH} ký tự`,
  acceptTerms: "Bạn cần đồng ý với điều khoản sử dụng",
  password: `Mật khẩu phải có ít nhất ${PASSWORD_MIN_LENGTH} ký tự`,
  token: "Liên kết không hợp lệ",
};
const EMPTY_PASSWORD_MESSAGE = "Hãy nhập mật khẩu";
const FALLBACK_MESSAGE = "Giá trị không hợp lệ";

/** Zod parse-time error map: contract schemas keep their rules, users get Vietnamese text. */
export function vietnameseIssueMessage(issue: IssueLike): string {
  const field = String(issue.path?.[0] ?? "");
  // Login/delete forms only require a non-empty password (see loginBodySchema).
  if (field === "password" && issue.code === "too_small" && issue.minimum === 1) return EMPTY_PASSWORD_MESSAGE;
  return FIELD_MESSAGES[field] ?? FALLBACK_MESSAGE;
}
