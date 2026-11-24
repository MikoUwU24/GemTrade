import { describe, expect, it } from 'vitest';
import { canChangeNickname, isSessionExpired, tokenState } from './session-policy.js';

const DAY_MS = 86_400_000;
const THIRTY_DAYS = 30;
const THIRTY_DAYS_MS = THIRTY_DAYS * DAY_MS;
const ONE_SECOND_MS = 1000;
const now = new Date('2026-01-31T00:00:00Z');

describe('isSessionExpired', () => {
  it('is false at exactly 30 days', () => {
    expect(isSessionExpired(new Date(now.getTime() - THIRTY_DAYS_MS), now)).toBe(false);
  });
  it('is true at 30 days + 1 ms', () => {
    expect(isSessionExpired(new Date(now.getTime() - THIRTY_DAYS_MS - 1), now)).toBe(true);
  });
});

describe('tokenState', () => {
  const past = new Date(now.getTime() - ONE_SECOND_MS);
  const future = new Date(now.getTime() + ONE_SECOND_MS);
  it('prefers used over expired', () => {
    expect(tokenState({ expiresAt: past, usedAt: past }, now)).toBe('used');
  });
  it('reports expired and valid', () => {
    expect(tokenState({ expiresAt: past, usedAt: null }, now)).toBe('expired');
    expect(tokenState({ expiresAt: future, usedAt: null }, now)).toBe('valid');
  });
});

describe('canChangeNickname', () => {
  it('allows when never changed or 30 days passed', () => {
    expect(canChangeNickname(null, now)).toBe(true);
    expect(canChangeNickname(new Date(now.getTime() - THIRTY_DAYS_MS), now)).toBe(true);
    expect(canChangeNickname(new Date(now.getTime() - THIRTY_DAYS_MS + 1), now)).toBe(false);
  });
});
