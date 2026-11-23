const CONTROL_CHARACTERS = /[\u0000-\u001f]/;
const LOGIN_PATH = /^\/login(?:[/?#]|$)/;

/**
 * Only same-site absolute paths may be redirect targets. Rejects other origins, protocol-relative and
 * backslash forms, control characters (also percent-encoded, which browsers decode), and /login (redirect loop).
 */
export function safeNextPath(next: string | undefined): string {
  if (next === undefined || !next.startsWith("/")) return "/";
  let decoded: string;
  try {
    decoded = decodeURIComponent(next);
  } catch {
    return "/";
  }
  const isUnsafe = [next, decoded].some(
    (candidate) =>
      CONTROL_CHARACTERS.test(candidate) ||
      candidate.startsWith("//") ||
      candidate.startsWith("/\\") ||
      LOGIN_PATH.test(candidate),
  );
  return isUnsafe ? "/" : next;
}
