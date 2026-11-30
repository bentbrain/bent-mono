import Script from "next/script";
import toolbar from "@/.feedback-toolbar.json";

/**
 * Loads the feedback toolbar once the page is idle. It stays hidden until
 * the feedback service recognises a signed-in project member.
 */
export function FeedbackToolbar() {
  return (
    <Script
      src={`${toolbar.server}/embed.js`}
      data-project={toolbar.projectId}
      strategy="lazyOnload"
    />
  );
}
