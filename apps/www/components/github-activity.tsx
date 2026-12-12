"use client";

import { useEffect, useState } from "react";
import { ArrowUpRight, GitMerge } from "lucide-react";
import { weekStart, type Activity } from "@/lib/activity";

export function WeeklyMerges() {
  const [activity, setActivity] = useState<Activity | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const hour = 3_600_000;
      timer = setTimeout(refresh, hour - (Date.now() % hour));
      setActivity((current) =>
        current?.weekStart === weekStart(Date.now()) ? current : null,
      );
      try {
        const response = await fetch("/api/activity", {
          signal: controller.signal,
        });
        if (!response.ok) return;
        const summary: Activity = await response.json();
        if (!controller.signal.aborted) setActivity(summary);
      } catch {
        // The static portfolio remains usable offline.
      }
    }
    void refresh();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, []);

  if (!activity || activity.mergedPRs === null) return null;
  return (
    <a
      href={activity.searchUrl}
      target="_blank"
      rel="noopener noreferrer"
      title="Public pull requests I authored, merged since Monday in Brisbane"
      data-slot="weekly-merges"
      className="inline-flex min-h-6 items-center gap-2 text-sm font-medium underline-offset-4 hover:underline"
    >
      <GitMerge
        aria-hidden="true"
        className="size-4 text-emerald-700 dark:text-emerald-400"
      />
      <span>
        <strong className="font-mono font-semibold">
          {activity.mergedPRs}
        </strong>{" "}
        {activity.mergedPRs === 1 ? "PR" : "PRs"} merged this week
      </span>
      <ArrowUpRight
        aria-hidden="true"
        className="size-4 text-muted-foreground"
      />
    </a>
  );
}
