import { Data, Effect } from "effect";

import type { z } from "zod";

class StoreDecodeError extends Data.TaggedError("StoreDecodeError")<{
  entity: string;
  message: string;
}> {}

export function decodeOptional<A>(
  schema: z.ZodType<A>,
  value: unknown,
  entity: string,
) {
  return value === undefined
    ? Effect.succeed(null)
    : decodeRequired(schema, value, entity);
}

export function decodeRequired<A>(
  schema: z.ZodType<A>,
  value: unknown,
  entity: string,
) {
  if (value === undefined) {
    return Effect.fail(
      new StoreDecodeError({
        entity,
        message: "The database returned no row.",
      }),
    );
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    return Effect.fail(
      new StoreDecodeError({
        entity,
        message: parsed.error.issues.map((issue) => issue.message).join("; "),
      }),
    );
  }
  return Effect.succeed(parsed.data);
}
