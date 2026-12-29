import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

function read() {
  try {
    return decodeURIComponent(location.hash.slice(1));
  } catch {
    return "";
  }
}

/** The URL fragment, which selects the open project or the contact form. */
export function useHash() {
  return useSyncExternalStore(subscribe, read, () => "");
}

export function clearHash() {
  history.replaceState(history.state, "", location.pathname + location.search);
  // replaceState doesn't fire hashchange, so tell the components that use it.
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}
