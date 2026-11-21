// Smoke fixture: embedded `86400` trips `no-magic-numbers`. Proves base preset loaded.
export function deadlineFromNow(): number {
  return Date.now() + 86400 * 1000;
}
