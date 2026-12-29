import { useSyncExternalStore } from "react";

// Matches the `canvas` variant in app/globals.css.
const query =
  "(min-width: 1700px) and (min-aspect-ratio: 9/4) and (min-height: 700px)";

function subscribe(onChange: () => void) {
  const media = window.matchMedia(query);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/** Whether the window has room to show project details beside the projects. */
export function useCanvas() {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}
