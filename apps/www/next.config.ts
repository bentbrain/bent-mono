import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // PostHog's ingestion API uses trailing slashes, so keep them on /ingest requests.
  skipTrailingSlashRedirect: true,
  async headers() {
    return [
      {
        source: "/:path*",
        // Requests to the same-origin analytics proxy only need the site origin.
        headers: [{ key: "Referrer-Policy", value: "strict-origin" }],
      },
    ];
  },
  async rewrites() {
    return [
      {
        source: "/ingest/static/:path*",
        destination: "https://us-assets.i.posthog.com/static/:path*",
      },
      {
        source: "/ingest/array/:path*",
        destination: "https://us-assets.i.posthog.com/array/:path*",
      },
      {
        source: "/ingest/:path*",
        destination: "https://us.i.posthog.com/:path*",
      },
    ];
  },
};

export default nextConfig;
