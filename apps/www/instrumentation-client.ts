import posthog from "posthog-js";

const posthogKey = process.env.NEXT_PUBLIC_POSTHOG_KEY;

// Analytics run only where the project key is configured (production on Vercel).
if (posthogKey) {
  posthog.init(posthogKey, {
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
        name: request.name?.split(/[?#]/, 1)[0],
      }),
    },
  });
}
