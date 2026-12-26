import { Data, Effect } from "effect";

class RequestBodyError extends Data.TaggedError("RequestBodyError")<{
  reason: "too_large" | "unreadable";
}> {}

/** Reads a request body and stops as soon as it passes `maxBytes`. */
export const readRequestText = (request: Request, maxBytes: number) =>
  Effect.tryPromise({
    try: () => readText(request, maxBytes),
    catch: (error) =>
      error instanceof RequestBodyError
        ? error
        : new RequestBodyError({ reason: "unreadable" }),
  }).pipe(Effect.withSpan("http.request.read_body"));

/** Reads a URL-encoded form whose field names each appear once. */
export const readRequestForm = (request: Request, maxBytes: number) =>
  Effect.gen(function* () {
    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.startsWith("application/x-www-form-urlencoded")) {
      return yield* Effect.fail(new RequestBodyError({ reason: "unreadable" }));
    }
    const fields = [
      ...new URLSearchParams(yield* readRequestText(request, maxBytes)),
    ];
    if (new Set(fields.map(([name]) => name)).size !== fields.length) {
      return yield* Effect.fail(new RequestBodyError({ reason: "unreadable" }));
    }
    return Object.fromEntries(fields);
  });

async function readText(request: Request, maxBytes: number): Promise<string> {
  const tooLarge = new RequestBodyError({ reason: "too_large" });
  if (Number(request.headers.get("content-length") ?? "0") > maxBytes) {
    throw tooLarge;
  }
  if (!request.body) {
    return "";
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop early cancels the stream.
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > maxBytes) {
      throw tooLarge;
    }
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(
    Buffer.concat(chunks),
  );
}
