/**
 * Request paths served by the Hono backend in the single-process server.
 * Everything else is rendered by the Astro SSR console.
 */
export function isBackendPath(url: string): boolean {
  return (
    url.startsWith('/api/') ||
    url.startsWith('/pub/') ||
    // Browser-facing SSO leg. It must reach Hono rather than the Astro
    // console: the console would 302 it to the admin login page, which is a
    // different identity and would break every product's login redirect.
    url.startsWith('/auth/') ||
    url === '/healthz' ||
    url === '/readyz' ||
    url === '/metrics'
  );
}
