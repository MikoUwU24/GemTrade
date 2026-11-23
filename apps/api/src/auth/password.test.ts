import { describe, expect, it } from 'vitest';
import { checkPasswordPolicy, hashPassword, verifyPassword } from './password.js';

describe('checkPasswordPolicy', () => {
  it('rejects common passwords', () => {
    expect(checkPasswordPolicy('password123')).toEqual({ ok: false, code: 'PASSWORD_TOO_COMMON' });
  });
  it('compares case-insensitively', () => {
    expect(checkPasswordPolicy('Password123')).toEqual({ ok: false, code: 'PASSWORD_TOO_COMMON' });
  });
  it('rejects short passwords', () => {
    expect(checkPasswordPolicy('abcdefghi')).toEqual({ ok: false, code: 'PASSWORD_TOO_SHORT' });
  });
  it('accepts a strong password', () => {
    expect(checkPasswordPolicy('correct-horse-battery-7')).toEqual({ ok: true });
  });
});

describe('hashing', () => {
  it('verifies right and wrong passwords', async () => {
    const hash = await hashPassword('correct-horse-battery-7');
    expect(hash).toContain('$argon2id$');
    expect(await verifyPassword(hash, 'correct-horse-battery-7')).toBe(true);
    expect(await verifyPassword(hash, 'wrong-horse-battery-7')).toBe(false);
  });
});
