import type { MetadataRoute } from "next";
import { profile } from "@/lib/profile";

// The agent guides and JSON endpoints request noindex, so only the portfolio
// is listed.
export default function sitemap(): MetadataRoute.Sitemap {
  return [{ url: profile.portfolio }];
}
