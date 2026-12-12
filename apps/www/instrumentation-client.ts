import posthog from "posthog-js";
import { registerBrowserTools } from "@/lib/browser-agent";

registerBrowserTools();

const posthogKey = process.env.NEXT_PUBLIC_POSTHOG_KEY;

function pageUrl(url: string) {
  return url.split(/[?#]/, 1)[0];
}

function startPostHog(key: string) {
  posthog.init(key, {
    // Route analytics requests through the site's /ingest rewrite.
    api_host: "/ingest",
    ui_host: "https://us.posthog.com",
    defaults: "2026-08-30",
    // Each full page load gets a new anonymous session.
    persistence: "memory",
    person_profiles: "never",
    respect_dnt: true,
    autocapture: {
      dom_event_allowlist: ["click"],
      css_selector_allowlist: ["[data-ph-capture-attribute-interaction]"],
    },
    mask_all_text: true,
    capture_pageleave: true,
    capture_heatmaps: true,
    before_send: (event) => {
      const { properties } = event;
      for (const key of [
        "$current_url",
        "$session_entry_url",
        "$referrer",
        "$session_entry_referrer",
      ]) {
        const value: unknown = properties[key];
        if (typeof value === "string") properties[key] = pageUrl(value);
      }

      // PostHog keys each batch of heatmap points by URL. Combine points
      // from query and fragment variants of the same page.
      const heatmapData: unknown = properties.$heatmap_data;
      if (heatmapData && typeof heatmapData === "object") {
        const pointsByPage = new Map<string, unknown[]>();
        for (const [url, points] of Object.entries(heatmapData)) {
          if (!Array.isArray(points)) continue;
          const page = pageUrl(url);
          pointsByPage.set(page, (pointsByPage.get(page) ?? []).concat(points));
        }
        properties.$heatmap_data = Object.fromEntries(pointsByPage);
      }
      return event;
    },
    disable_session_recording: false,
    enable_recording_console_log: false,
    capture_performance: false,
    session_recording: {
      maskAllInputs: true,
      blockSelector:
        'input[type="hidden"], input[type="file"], [contenteditable]',
      recordHeaders: false,
      recordBody: false,
      // Replay needs the page path. Query strings and fragments can contain
      // visitor data, so leave them out of the recorded URL.
      maskCapturedNetworkRequestFn: (request) => ({
        ...request,
        name: request.name && pageUrl(request.name),
      }),
    },
  });
}

// Analytics run only where the project key is configured (production on Vercel).
if (posthogKey) {
  // Serve the replay recorder from the site's own bundle. Privacy filter lists
  // such as EasyPrivacy block PostHog's hosted posthog-recorder.js on every
  // domain, which stops replay while page views still arrive. The recorder
  // registers itself before init, so the SDK finds it without fetching that
  // script. If this chunk fails to load, PostHog falls back to its hosted copy.
  const start = () => startPostHog(posthogKey);
  import("posthog-js/dist/posthog-recorder").then(start, start);
}
