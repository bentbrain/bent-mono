// Pages that depend on the sign-in session or on Drive's own cookies, which
// exist only on the host in APP_URL. Tesla may return to another Drive host.
const sessionPaths =
  /^\/(?:admin|auth|commands|connections|oauth\/authorize|oauth\/consent|sign-in|sign-up)(?:\/|$)/;

/** Returns where to send a page request that arrived on another Drive host. */
export function canonicalPageUrl(
  request: Request,
  appUrl: string | undefined,
): URL | null {
  if (!appUrl || (request.method !== "GET" && request.method !== "HEAD")) {
    return null;
  }
  const url = new URL(request.url);
  const canonical = new URL(appUrl);
  const host = request.headers.get("host") ?? url.host;
  if (host === canonical.host || !sessionPaths.test(url.pathname)) {
    return null;
  }
  return new URL(`${url.pathname}${url.search}`, canonical);
}
