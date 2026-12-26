import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

import { canonicalPageUrl } from "@/lib/canonical-host";

import type { NextFetchEvent, NextRequest } from "next/server";

const appUrl = process.env.APP_URL;

const withClerk = clerkMiddleware({
  signInUrl: "/sign-in",
  signUpUrl: "/sign-up",
  // Accept only sessions issued to this site, not to sibling subdomains.
  authorizedParties: appUrl ? [new URL(appUrl).origin] : undefined,
});

export default function proxy(request: NextRequest, event: NextFetchEvent) {
  const canonicalUrl = canonicalPageUrl(request, appUrl);
  return canonicalUrl
    ? NextResponse.redirect(canonicalUrl, {
        headers: { "cache-control": "no-store" },
        status: 307,
      })
    : withClerk(request, event);
}

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
