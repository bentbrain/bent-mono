import type { SpanProcessor } from "@opentelemetry/sdk-trace-base";

const vehiclePath = /(\/api\/1\/vehicles\/)[^/\s]+/g;

/** Removes query strings and VINs from the URLs and paths in a trace value. */
export function redactUrlDetails(text: string): string {
  return text
    .split(" ")
    .map((word) => (word.includes("/") ? withoutQuery(word) : word))
    .join(" ")
    .replace(vehiclePath, "$1:vin");
}

function withoutQuery(url: string): string {
  const end = url.search(/[?#]/);
  return end === -1 ? url : url.slice(0, end);
}

/**
 * Keeps query strings and VINs out of exported spans. It must come before the
 * processors that export them.
 */
export const urlRedactingSpanProcessor: SpanProcessor = {
  onStart: () => undefined,
  onEnding: (span) => {
    span.updateName(redactUrlDetails(span.name));
    for (const [name, value] of Object.entries(span.attributes)) {
      if (typeof value === "string") {
        span.setAttribute(name, redactUrlDetails(value));
      }
    }
  },
  onEnd: () => undefined,
  forceFlush: () => Promise.resolve(),
  shutdown: () => Promise.resolve(),
};
