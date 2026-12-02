import { describe, expect, it } from 'vitest';
import {
  signServiceCredential,
  verifyServiceCredential,
} from '../src/crypto/jwt.js';

const secret = 'service-identity-signing-key-0123456789abcdef';

const claims = {
  iss: 'model-hub' as const,
  sub: 'ops-console',
  aud: ['zeus', 'commerce-os'],
  scope: ['zeus:roster:read', 'commerce:orders:read'],
  iat: 1700000000,
  exp: 1700000900,
  jti: '00000000-0000-4000-8000-000000000000',
};

describe('service credential JWT', () => {
  it('round-trips claims', () => {
    const token = signServiceCredential(secret, claims);
    const decoded = verifyServiceCredential(secret, token);
    expect(decoded).not.toBeNull();
    expect(decoded).toEqual(claims);
  });

  it('rejects a token signed with a different secret', () => {
    const token = signServiceCredential(secret, claims);
    const other = 'another-service-identity-key-0123456789abcdef';
    expect(verifyServiceCredential(other, token)).toBeNull();
  });

  it('rejects a tampered payload', () => {
    const token = signServiceCredential(secret, claims);
    const parts = token.split('.');
    const tamperedPayload = Buffer.from(
      JSON.stringify({ ...claims, sub: 'attacker' }),
    ).toString('base64url');
    const tampered = `${parts[0] ?? ''}.${tamperedPayload}.${parts[2] ?? ''}`;
    expect(verifyServiceCredential(secret, tampered)).toBeNull();
  });

  it('rejects a non-HS256 algorithm header', () => {
    const header = Buffer.from(
      JSON.stringify({ alg: 'none', typ: 'JWT' }),
    ).toString('base64url');
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const signature = Buffer.from('sig').toString('base64url');
    expect(
      verifyServiceCredential(secret, `${header}.${payload}.${signature}`),
    ).toBeNull();
  });

  it('rejects malformed tokens', () => {
    expect(verifyServiceCredential(secret, 'not-a-jwt')).toBeNull();
    expect(verifyServiceCredential(secret, 'a.b')).toBeNull();
    expect(verifyServiceCredential(secret, 'a.b.c.d')).toBeNull();
  });
});
