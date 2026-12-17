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
          { key: "Referrer-Policy", value: "no-referrer" },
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
