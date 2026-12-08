const RUN_OCTET_MOD = 200;
const RUN_OCTET_OFFSET = 10;
const MS_PER_SECOND = 1000;

/**
 * Distinct synthetic client IP (RFC 5737 TEST-NET-2) per E2E spec so
 * production per-IP rate limits stay active without colliding across specs or runs.
 */
export function specClientIp(specIndex: number): string {
  const runOctet =
    process.env.E2E_RUN_OCTET ??
    String((Math.floor(Date.now() / MS_PER_SECOND) % RUN_OCTET_MOD) + RUN_OCTET_OFFSET);
  return `198.51.${runOctet}.${String(specIndex)}`;
}

export function specClientHeaders(specIndex: number): Readonly<Record<string, string>> {
  return { "cf-connecting-ip": specClientIp(specIndex) };
}
