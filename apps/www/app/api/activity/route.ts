import { unstable_cache } from "next/cache";
import { readActivity } from "@/lib/activity";

export const dynamic = "force-dynamic";

async function publicGitHub(path: string): Promise<unknown> {
  try {
    const response = await fetch(`https://api.github.com${path}`, {
      cache: "no-store",
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "bent.build",
      },
      signal: AbortSignal.timeout(4500),
    });
    return response.ok ? await response.json() : null;
  } catch {
    // Hide the counter when GitHub is unavailable.
    return null;
  }
}

// Cache only the public summary. A fresh key at the hour also resets Monday's count.
export async function GET() {
  const hour = Math.floor(Date.now() / 3_600_000);
  const hourlyActivity = unstable_cache(
    () => readActivity(Date.now(), publicGitHub),
    ["github-activity", String(hour)],
    { revalidate: 3600 },
  );
  return Response.json(await hourlyActivity());
}
