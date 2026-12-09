// redirect_uri allow-list matching for the OAuth2 authorization-code leg.
//
// A product registers its callback URIs in projects.allowed_redirect_uris.
// Exact match is the rule; the one exception is a dynamic loopback port, which
// native/CLI clients need because they cannot know the port before binding
// (RFC 8252 §7.3). Wildcards anywhere else would let a leaked code be
// redirected to an attacker-chosen host, so they are refused outright.

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const WILDCARD_PORT = '*';

function parse(uri: string): URL | null {
  try {
    return new URL(uri);
  } catch {
    return null;
  }
}

function isLoopback(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.toLowerCase());
}

// A registered entry may carry a wildcard port (`http://127.0.0.1:*/callback`).
// URL cannot parse that, so swap in a placeholder port to get a comparable
// shape, then compare the port separately.
function splitPattern(pattern: string): { url: URL; wildcardPort: boolean } | null {
  const wildcardPort = isLoopbackWildcardPortPattern(pattern);
  const normalized = wildcardPort
    ? pattern.replace(`:${WILDCARD_PORT}/`, ':1/')
    : pattern;
  const url = parse(normalized);
  if (!url) return null;
  return { url, wildcardPort };
}

function isLoopbackWildcardPortPattern(pattern: string): boolean {
  return pattern.includes(`:${WILDCARD_PORT}/`);
}

// Scheme rule: https everywhere, plain http only for loopback. A product on
// the same machine is the normal local case; anything reachable off-host must
// be encrypted or the authorization code travels in cleartext.
export function isSchemeAcceptable(url: URL): boolean {
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && isLoopback(url.hostname);
}

export function isRedirectUriAllowed(
  allowed: readonly string[],
  candidate: string,
): boolean {
  const target = parse(candidate);
  if (!target) return false;
  if (!isSchemeAcceptable(target)) return false;
  // Fragments are never sent to a server and have no place in a callback.
  if (target.hash !== '') return false;

  for (const pattern of allowed) {
    if (pattern === candidate) return true;

    if (!isLoopbackWildcardPortPattern(pattern)) continue;
    const parsed = splitPattern(pattern);
    if (!parsed) continue;
    // The wildcard is only meaningful for a loopback host; refuse to honour
    // it on anything else even if someone registered it by mistake.
    if (!isLoopback(parsed.url.hostname)) continue;
    if (!isLoopback(target.hostname)) continue;

    if (
      parsed.url.protocol === target.protocol &&
      parsed.url.hostname.toLowerCase() === target.hostname.toLowerCase() &&
      parsed.url.pathname === target.pathname &&
      parsed.url.search === target.search
    ) {
      return true;
    }
  }

  return false;
}

// Validate a pattern before it is stored, so a bad entry fails at
// configuration time rather than silently never matching.
export function validateRedirectUriPattern(pattern: string): string | null {
  if (isLoopbackWildcardPortPattern(pattern)) {
    const parsed = splitPattern(pattern);
    if (!parsed) return 'malformed redirect uri';
    if (!isLoopback(parsed.url.hostname)) {
      return 'wildcard port is only allowed for loopback hosts';
    }
    if (!isSchemeAcceptable(parsed.url)) {
      return 'loopback redirect uri must use http or https';
    }
    return null;
  }
  const url = parse(pattern);
  if (!url) return 'malformed redirect uri';
  if (url.hash !== '') return 'redirect uri must not contain a fragment';
  if (!isSchemeAcceptable(url)) {
    return 'non-loopback redirect uri must use https';
  }
  return null;
}

export function parseRedirectUriList(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}
