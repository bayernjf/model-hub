import { createHmac, timingSafeEqual } from 'node:crypto';

// Service-identity credential claims. `aud` and `scope` are arrays because one
// caller may invoke several audiences, each with several scopes. The first
// segment of every scope must belong to `aud` (enforced at issuance time).
export interface ServiceCredentialClaims {
  iss: 'model-hub';
  sub: string;
  aud: string[];
  scope: string[];
  iat: number;
  exp: number;
  jti: string;
}

export function base64url(input: string | Buffer): string {
  const buffer = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buffer.toString('base64url');
}

export function fromBase64url(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

// Sign an HS256 JWT. The signing secret is the shared symmetric
// SERVICE_IDENTITY_SIGNING_KEY; audience services verify with the same value.
export function signServiceCredential(
  secret: string,
  claims: ServiceCredentialClaims,
): string {
  const header = { alg: 'HS256', typ: 'JWT' };
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(
    JSON.stringify(claims),
  )}`;
  const signature = createHmac('sha256', secret).update(signingInput).digest();
  return `${signingInput}.${base64url(signature)}`;
}

// Verify signature and algorithm, then return the parsed claims. Returns null
// on any structural, algorithm or signature failure. Callers still check
// aud / exp / scope afterwards.
export function verifyServiceCredential(
  secret: string,
  token: string,
): ServiceCredentialClaims | null {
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
    return JSON.parse(
      fromBase64url(payloadPart).toString('utf8'),
    ) as ServiceCredentialClaims;
  } catch {
    return null;
  }
}
