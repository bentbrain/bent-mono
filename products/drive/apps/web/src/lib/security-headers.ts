interface Header {
  key: string;
  value: string;
}

const challenges = "https://challenges.cloudflare.com";
const clerkProtect = "https://*.protect.clerk.com";

/** Headers for every page and API response. */
export function securityHeaders(
  clerkPublishableKey: string | undefined,
): Header[] {
  return [
    {
      key: "Content-Security-Policy",
      value: contentSecurityPolicy(clerkPublishableKey),
    },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    // "no-referrer" would make browsers send `Origin: null` on form posts,
    // which the same-origin checks reject.
    { key: "Referrer-Policy", value: "same-origin" },
  ];
}

// The policy has no form-action. Browsers apply it to every redirect after a
// form post, and the consent form continues to Tesla and then to the client.
// Static pages carry Next.js's inline scripts, so scripts allow 'unsafe-inline'
// from the page and otherwise load only from this site and Clerk.
function contentSecurityPolicy(clerkPublishableKey: string | undefined) {
  const clerk = clerkOrigin(clerkPublishableKey);
  const directives = {
    "default-src": ["'self'"],
    "script-src": [
      "'self'",
      "'unsafe-inline'",
      ...(process.env.NODE_ENV === "development" ? ["'unsafe-eval'"] : []),
      ...clerk,
      challenges,
      clerkProtect,
    ],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", "https://img.clerk.com"],
    "font-src": ["'self'", "data:"],
    "connect-src": [
      "'self'",
      ...clerk,
      "https://clerk-telemetry.com",
      "https://*.clerk-telemetry.com",
      `${clerkProtect}:*`,
    ],
    "frame-src": ["'self'", challenges, clerkProtect],
    "worker-src": ["'self'", "blob:"],
    "object-src": ["'none'"],
    "base-uri": ["'none'"],
    "frame-ancestors": ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
}

// A Clerk publishable key is `pk_live_` or `pk_test_` followed by the base64
// of its Frontend API host and a trailing `$`.
function clerkOrigin(publishableKey: string | undefined): string[] {
  const encodedHost = publishableKey?.trim().split("_")[2] ?? "";
  const host = Buffer.from(encodedHost, "base64")
    .toString("utf8")
    .replace(/\$$/, "");
  return /^[a-z\d.-]+$/i.test(host) ? [`https://${host}`] : [];
}
