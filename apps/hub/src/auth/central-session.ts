import { createHmac, timingSafeEqual } from 'node:crypto';

// The hub's central SSO cookie. It carries a session id (not a token) plus an
// HMAC, so logout and forced revocation take effect immediately: the cookie
// points at a row that can be revoked, rather than at a self-contained token
// that stays valid until it expires.
//
// SameSite=Lax (not Strict) is deliberate: the cookie has to be sent on the
// top-level GET navigation that /auth/authorize is, when a product redirects a
// browser there to complete a login.
export const CENTRAL_COOKIE = 'mh_session';
const CENTRAL_TTL_SECONDS = 30 * 24 * 3600;

function sign(value: string, secret: string): string {
  return createHmac('sha256', secret).update(value).digest('base64url');
}

export function createCentralCookieValue(
  sessionId: string,
  secret: string,
): string {
  return `${sessionId}.${sign(sessionId, secret)}`;
}

export function parseCentralCookieValue(
  value: string,
  secret: string,
): string | null {
  const dot = value.lastIndexOf('.');
  if (dot <= 0) return null;
  const sessionId = value.slice(0, dot);
  const signature = value.slice(dot + 1);
  const expected = sign(sessionId, secret);

  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  return sessionId;
}

export function parseCentralCookie(
  cookieHeader: string | null | undefined,
): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${CENTRAL_COOKIE}=`)) {
      return decodeURIComponent(trimmed.slice(CENTRAL_COOKIE.length + 1));
    }
  }
  return null;
}

export function setCentralCookie(value: string, secure: boolean): string {
  const secureFlag = secure ? '; Secure' : '';
  return `${CENTRAL_COOKIE}=${encodeURIComponent(
    value,
  )}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${CENTRAL_TTL_SECONDS}${secureFlag}`;
}

export function clearCentralCookie(secure: boolean): string {
  const secureFlag = secure ? '; Secure' : '';
  return `${CENTRAL_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`;
}
