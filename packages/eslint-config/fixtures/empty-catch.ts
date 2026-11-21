// Smoke fixture: bare `catch {}` trips `no-empty`. Proves base preset loaded.
export function silent(): void {
  try {
    JSON.parse("bad");
  } catch {
  }
}
