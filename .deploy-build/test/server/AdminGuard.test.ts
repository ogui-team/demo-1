import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import {
  ADMIN_API_TOKEN_ENV,
  constantTimeEquals,
  evaluateAdminRequest,
  readConfiguredAdminToken,
} from '../../server/src/auth/admin-guard';

/**
 * Regression cover for the gate in front of `POST /inventory/give` and
 * `POST /inventory/give-instance`. Those routes write into an arbitrary
 * `playerId` supplied by the caller and used to be reachable by anyone, so the
 * important assertions are the negative ones.
 */
describe('admin api guard', () => {
  const original = process.env[ADMIN_API_TOKEN_ENV];

  beforeEach(() => {
    delete process.env[ADMIN_API_TOKEN_ENV];
  });

  afterEach(() => {
    if (original === undefined) {
      delete process.env[ADMIN_API_TOKEN_ENV];
    } else {
      process.env[ADMIN_API_TOKEN_ENV] = original;
    }
  });

  it('does not exist at all while no token is configured', () => {
    // 404, not 403: an operator who never sets the variable must not end up
    // with a reachable write path, and a 404 does not advertise one to a prober.
    const decision = evaluateAdminRequest({ headers: {} });
    expect(decision).toEqual({ allowed: false, status: 404, error: 'admin_api_disabled' });
  });

  it('treats an empty or whitespace-only token as not configured', () => {
    process.env[ADMIN_API_TOKEN_ENV] = '   ';
    expect(readConfiguredAdminToken()).toBeNull();
    expect(evaluateAdminRequest({ headers: {} }).allowed).toBe(false);
  });

  it('rejects an anonymous caller once a token is configured', () => {
    process.env[ADMIN_API_TOKEN_ENV] = 's3cret-admin-token';
    expect(evaluateAdminRequest({ headers: {} })).toEqual({
      allowed: false,
      status: 401,
      error: 'admin_unauthorized',
    });
  });

  it('rejects a wrong token and any non-bearer scheme', () => {
    process.env[ADMIN_API_TOKEN_ENV] = 's3cret-admin-token';

    for (const headers of [
      { authorization: 'Bearer wrong-token' },
      { authorization: 'Bearer ' },
      { authorization: 'Bearer' },
      { authorization: 'Basic czNjcmV0LWFkbWluLXRva2Vu' },
      { authorization: 's3cret-admin-token' },
      { 'x-admin-token': 's3cret-admin-token' },
    ]) {
      expect(evaluateAdminRequest({ headers }).allowed).toBe(false);
    }
  });

  it('accepts the configured bearer token, case-insensitively on the scheme', () => {
    process.env[ADMIN_API_TOKEN_ENV] = 's3cret-admin-token';
    expect(evaluateAdminRequest({ headers: { authorization: 'Bearer s3cret-admin-token' } }).allowed).toBe(true);
    expect(evaluateAdminRequest({ headers: { authorization: 'bearer s3cret-admin-token' } }).allowed).toBe(true);
  });

  it('accepts the token when express presents it as an array', () => {
    process.env[ADMIN_API_TOKEN_ENV] = 's3cret-admin-token';
    expect(evaluateAdminRequest({ headers: { authorization: ['Bearer s3cret-admin-token'] } }).allowed).toBe(true);
  });

  it('does not match a token that is a prefix or superset of the configured one', () => {
    process.env[ADMIN_API_TOKEN_ENV] = 's3cret-admin-token';
    expect(evaluateAdminRequest({ headers: { authorization: 'Bearer s3cret-admin-toke' } }).allowed).toBe(false);
    expect(evaluateAdminRequest({ headers: { authorization: 'Bearer s3cret-admin-tokens' } }).allowed).toBe(false);
    expect(evaluateAdminRequest({ headers: { authorization: 'Bearer s3cret-admin-token ' } }).allowed).toBe(true);
  });

  describe('constantTimeEquals', () => {
    it('is true only for identical strings', () => {
      expect(constantTimeEquals('abc', 'abc')).toBe(true);
      expect(constantTimeEquals('abc', 'abd')).toBe(false);
      expect(constantTimeEquals('', '')).toBe(true);
    });

    it('does not throw on differing lengths', () => {
      // Raw timingSafeEqual throws here, which is why both sides are hashed first.
      expect(() => constantTimeEquals('short', 'a-much-longer-value')).not.toThrow();
      expect(constantTimeEquals('short', 'a-much-longer-value')).toBe(false);
    });
  });
});
