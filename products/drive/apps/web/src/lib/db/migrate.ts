import { readFile } from "node:fs/promises";
import { join } from "node:path";

import * as PgClient from "@effect/sql-pg/PgClient";
import { Data, Effect } from "effect";

class MigrationFileError extends Data.TaggedError("MigrationFileError")<{
  path: string;
  message: string;
}> {}

/**
 * Applies db/schema.sql in one transaction. It can run again safely, and it
 * gives up instead of waiting behind a long-running query.
 */
export const migrate = Effect.gen(function* () {
  const path = join(process.cwd(), "db", "schema.sql");
  const schema = yield* Effect.tryPromise({
    try: () => readFile(path, "utf8"),
    catch: (error) =>
      new MigrationFileError({
        path,
        message:
          error instanceof Error
            ? error.message
            : "Could not read the migration file.",
      }),
  });
  const sql = yield* PgClient.PgClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`SELECT set_config('lock_timeout', '10s', true)`;
      yield* Effect.forEach(
        splitStatements(schema),
        (statement) => sql.unsafe(statement),
        { discard: true },
      );
    }),
  );
}).pipe(Effect.withSpan("database.migrate"));

// Splits on each semicolon outside a $$ function body, which is one that an
// even number of $$ markers follows.
function splitStatements(schema: string): string[] {
  return schema
    .split(/;(?=(?:[^$]*\$\$[^$]*\$\$)*[^$]*$)/)
    .filter((statement) => statement.trim().length > 0);
}
