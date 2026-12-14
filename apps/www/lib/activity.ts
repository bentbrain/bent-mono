export type Activity = {
  checkedAt: string;
  weekStart: string;
  mergedPRs: number | null;
  searchUrl: string;
};

// Brisbane observes UTC+10 year-round. The week starts at local midnight on Monday.
const hour = 3_600_000;
const day = 24 * hour;
function midnight(now: number) {
  return Math.floor((now + 10 * hour) / day) * day - 10 * hour;
}

export function weekStart(now: number) {
  const today = midnight(now);
  const daysSinceMonday = (new Date(today + 10 * hour).getUTCDay() + 6) % 7;
  return new Date(today - daysSinceMonday * day)
    .toISOString()
    .replace(".000Z", "Z");
}

// The intro shows the weekly count once it reaches this many merges.
const visibleFrom = 20;

export function visibleMerges(activity: Activity | null): number | null {
  const count = activity?.mergedPRs ?? null;
  return count !== null && count >= visibleFrom ? count : null;
}

type ReadGitHub = (path: string) => Promise<unknown>;

export async function readActivity(
  now: number,
  read: ReadGitHub,
): Promise<Activity> {
  const start = weekStart(now);
  const query = new URLSearchParams({
    q: `is:pr is:merged author:bentbrain is:public merged:>=${start}`,
  });
  const search = await read(`/search/issues?${query}&per_page=1`);
  const total =
    search &&
    typeof search === "object" &&
    "incomplete_results" in search &&
    search.incomplete_results === false &&
    "total_count" in search &&
    typeof search.total_count === "number"
      ? search.total_count
      : null;
  return {
    checkedAt: new Date(now).toISOString(),
    weekStart: start,
    mergedPRs: total,
    searchUrl: `https://github.com/search?${query}&type=pullrequests`,
  };
}
