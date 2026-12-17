import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@bent-build/tesla-contracts"],
  async headers() {
    return [
      {
        source: "/oauth/consent",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'",
          },
          // "no-referrer" would make browsers send `Origin: null` on the
          // consent form post, which the same-origin check rejects.
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
      {
        source: "/.well-known/appspecific/com.tesla.3p.public-key.pem",
        headers: [
          {
            key: "Content-Type",
            value: "application/x-pem-file; charset=utf-8",
          },
          { key: "Cache-Control", value: "public, max-age=300" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
    ];
  },
};

export default nextConfig;
