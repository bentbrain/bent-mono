import type { NextConfig } from "next";

import { securityHeaders } from "./src/lib/security-headers";

const nextConfig: NextConfig = {
  transpilePackages: ["@bent-build/tesla-contracts"],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY),
      },
      {
        source: "/.well-known/appspecific/com.tesla.3p.public-key.pem",
        headers: [
          {
            key: "Content-Type",
            value: "application/x-pem-file; charset=utf-8",
          },
          { key: "Cache-Control", value: "public, max-age=300" },
        ],
      },
    ];
  },
};

export default nextConfig;
