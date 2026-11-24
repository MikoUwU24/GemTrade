import { NICKNAME_MAX_LENGTH, NICKNAME_MIN_LENGTH, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@gemtrade/contracts";

interface IssueLike {
  readonly code: string;
  readonly path?: readonly PropertyKey[];
  readonly minimum?: number | bigint;
  readonly maximum?: number | bigint;
}

const FIELD_MESSAGES: Record<string, string> = {
  email: "Email không hợp lệ",
  nickname: `Biệt danh phải từ ${NICKNAME_MIN_LENGTH} đến ${NICKNAME_MAX_LENGTH} ký tự`,
  acceptTerms: "Bạn cần đồng ý với điều khoản sử dụng",
  token: "Liên kết không hợp lệ",
};
const EMPTY_PASSWORD_MESSAGE = "Hãy nhập mật khẩu";
const PASSWORD_TOO_SHORT_MESSAGE = `Mật khẩu phải có ít nhất ${PASSWORD_MIN_LENGTH} ký tự`;
const PASSWORD_TOO_LONG_MESSAGE = `Mật khẩu chỉ được tối đa ${PASSWORD_MAX_LENGTH} ký tự`;
const FALLBACK_MESSAGE = "Giá trị không hợp lệ";

function passwordMessage(issue: IssueLike): string {
  // Login/delete forms only require a non-empty password (see loginBodySchema).
  if (issue.code === "too_small" && issue.minimum === 1) return EMPTY_PASSWORD_MESSAGE;
  if (issue.code === "too_small") return PASSWORD_TOO_SHORT_MESSAGE;
  if (issue.code === "too_big") return PASSWORD_TOO_LONG_MESSAGE;
  return FALLBACK_MESSAGE;
}

/** Zod parse-time error map: contract schemas keep their rules, users get Vietnamese text. */
export function vietnameseIssueMessage(issue: IssueLike): string {
  const field = String(issue.path?.[0] ?? "");
  if (field === "password") return passwordMessage(issue);
  return FIELD_MESSAGES[field] ?? FALLBACK_MESSAGE;
}
