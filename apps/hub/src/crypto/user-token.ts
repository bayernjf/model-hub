import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { base64url, fromBase64url } from './jwt.js';

// User access-token claims, per docs/20-unified-identity.md §4.1. Deliberately
// separate from ServiceCredentialClaims: a person and a service have different
// trust levels and different signing keys, so a leaked user key cannot mint a
// service credential or vice versa.
export interface UserTokenClaims {
  iss: 'model-hub';
  sub: string;
  org_id: string;
  org_kind: 'personal' | 'enterprise';
  aud: string[];
  scope: string[];
  iat: number;
  exp: number;
  jti: string;
}

export const USER_TOKEN_TTL_SECONDS = 900;

export function signUserToken(
  secret: string,
  claims: Omit<UserTokenClaims, 'iss' | 'iat' | 'exp' | 'jti'>,
  now: number = Date.now(),
): { token: string; claims: UserTokenClaims } {
  const iat = Math.floor(now / 1000);
  const full: UserTokenClaims = {
    iss: 'model-hub',
    sub: claims.sub,
    org_id: claims.org_id,
    org_kind: claims.org_kind,
    aud: claims.aud,
    scope: claims.scope,
    iat,
    exp: iat + USER_TOKEN_TTL_SECONDS,
    jti: randomUUID(),
  };
  const header = { alg: 'HS256', typ: 'JWT' };
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(
    JSON.stringify(full),
  )}`;
  const signature = createHmac('sha256', secret).update(signingInput).digest();
  return { token: `${signingInput}.${base64url(signature)}`, claims: full };
}

// Verify signature and algorithm, then return the parsed claims. Returns null
// on any structural, algorithm, signature or expiry failure. Callers still
// check `aud` and `scope` afterwards — the hub cannot know which product is
// asking, so audience binding is the product's job.
export function verifyUserToken(
  secret: string,
  token: string,
  now: number = Date.now(),
): UserTokenClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const headerPart = parts[0];
  const payloadPart = parts[1];
  const signaturePart = parts[2];
  if (!headerPart || !payloadPart || !signaturePart) return null;

  const signingInput = `${headerPart}.${payloadPart}`;
  const expected = createHmac('sha256', secret).update(signingInput).digest();
  let actual: Buffer;
  try {
    actual = fromBase64url(signaturePart);
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }

  try {
    const header = JSON.parse(fromBase64url(headerPart).toString('utf8')) as {
      alg?: unknown;
    };
    if (header.alg !== 'HS256') return null;

    const claims = JSON.parse(
      fromBase64url(payloadPart).toString('utf8'),
    ) as UserTokenClaims;
    if (claims.iss !== 'model-hub') return null;
    if (typeof claims.sub !== 'string' || claims.sub === '') return null;
    if (typeof claims.org_id !== 'string' || claims.org_id === '') return null;
    if (claims.org_kind !== 'personal' && claims.org_kind !== 'enterprise') {
      return null;
    }
    if (!Array.isArray(claims.aud) || !Array.isArray(claims.scope)) return null;
    if (typeof claims.exp !== 'number') return null;
    if (claims.exp <= Math.floor(now / 1000)) return null;
    return claims;
  } catch {
    return null;
  }
}
