import * as PgClient from "@effect/sql-pg/PgClient";
import { Data, Effect } from "effect";
import { z } from "zod";

/** The schema this version of Drive needs. Raise it with db/schema.sql. */
export const requiredSchemaVersion = 2;

class SchemaBehindError extends Data.TaggedError("SchemaBehindError")<{
  message: string;
}> {}

const trackedRowsSchema = z.array(z.object({ tracked: z.boolean() }));
const versionRowsSchema = z.array(
  z.object({ version: z.coerce.number().int().positive() }),
);

/** The migrated schema version. A database without version records is at 1. */
export const readSchemaVersion = Effect.gen(function* () {
  const sql = yield* PgClient.PgClient;
  const tracked = trackedRowsSchema.parse(
    yield* sql`SELECT to_regclass('drive_schema_versions') IS NOT NULL AS tracked`,
  );
  if (!tracked[0]?.tracked) {
    return 1;
  }
  const versions = versionRowsSchema.parse(
    yield* sql`SELECT version FROM drive_schema_versions ORDER BY version DESC LIMIT 1`,
  );
  return versions[0]?.version ?? 1;
}).pipe(Effect.withSpan("db.schema_version.get"));

let isSchemaCurrent = false;

/** Stops work until the database has the schema this version needs. */
export const requireCurrentSchema = Effect.gen(function* () {
  if (isSchemaCurrent) {
    return;
  }
  const version = yield* readSchemaVersion;
  if (version < requiredSchemaVersion) {
    return yield* Effect.fail(
      new SchemaBehindError({
        message: `The database is at schema version ${version}. This version of Drive needs ${requiredSchemaVersion}. Run the migration.`,
      }),
    );
  }
  isSchemaCurrent = true;
});
