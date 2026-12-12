import type { NextConfig } from "next";
import { linkHeader } from "./lib/agents";

const nextConfig: NextConfig = {
  transpilePackages: ["@bent/ui"],
  // PostHog's ingestion API uses trailing slashes, so keep them on /ingest requests.
  skipTrailingSlashRedirect: true,
  async headers() {
    return [
      ...[
        "/agents",
        "/AGENTS.md",
        "/llms.txt",
        "/api/activity",
        "/api/profile",
        "/api/skills",
        "/api/experience",
      ].map((source) => ({
        source,
        headers: [{ key: "X-Robots-Tag", value: "noindex" }],
      })),
      {
        source: "/",
        headers: [
          { key: "Link", value: linkHeader },
          { key: "Vary", value: "Accept" },
        ],
      },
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
