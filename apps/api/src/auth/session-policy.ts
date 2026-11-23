const DAY_MS = 86_400_000;
const RETENTION_DAYS = 30; // BR-04 sliding session and BR-06 nickname window
const SESSION_IDLE_LIMIT_MS = RETENTION_DAYS * DAY_MS;
const NICKNAME_CHANGE_INTERVAL_MS = RETENTION_DAYS * DAY_MS;

export function isSessionExpired(lastSeenAt: Date, now: Date): boolean {
  return now.getTime() - lastSeenAt.getTime() > SESSION_IDLE_LIMIT_MS;
}

export function tokenState(
  row: { expiresAt: Date; usedAt: Date | null },
  now: Date,
): 'valid' | 'used' | 'expired' {
  if (row.usedAt !== null) return 'used';
  return row.expiresAt.getTime() <= now.getTime() ? 'expired' : 'valid';
}

export function canChangeNickname(changedAt: Date | null, now: Date): boolean {
  if (changedAt === null) return true;
  return now.getTime() - changedAt.getTime() >= NICKNAME_CHANGE_INTERVAL_MS;
}
