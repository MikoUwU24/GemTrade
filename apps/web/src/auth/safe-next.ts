/** Only same-site absolute paths may be redirect targets; anything else (https://evil, //evil) falls back. */
export function safeNextPath(next: string | undefined): string {
  const isLocalPath = next !== undefined && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\");
  return isLocalPath ? next : "/";
}
