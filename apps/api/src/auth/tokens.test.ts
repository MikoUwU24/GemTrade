import { describe, expect, it } from 'vitest';
import { hashToken, newOpaqueToken } from './tokens.js';

describe('tokens', () => {
  it('generates distinct tokens whose hash matches', () => {
    const first = newOpaqueToken();
    const second = newOpaqueToken();
    expect(first.token).not.toBe(second.token);
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hashToken(first.token)).toBe(first.hash);
    expect(first.hash).toMatch(/^[0-9a-f]{64}$/);
  });
});
