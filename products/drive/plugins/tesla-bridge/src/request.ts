import { z } from "zod";

const requestTimeoutMs = 10_000;

/**
 * Sends a request to Tesla. It fails instead of waiting for longer than 10
 * seconds, or following a redirect with a credential.
 */
export function fetchTesla(
  url: string | URL,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(requestTimeoutMs),
  });
}

/** An address that is safe to send a Tesla credential to. */
export const endpointSchema = z
  .string()
  .url()
  .refine(
    isSecureEndpoint,
    "Use an https:// address, or http:// on this computer.",
  );

function isSecureEndpoint(value: string): boolean {
  const url = URL.parse(value);
  return (
    url?.protocol === "https:" ||
    (url?.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
  );
}
