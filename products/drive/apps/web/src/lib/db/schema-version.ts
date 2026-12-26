import * as PgClient from "@effect/sql-pg/PgClient";
import { Effect } from "effect";
import { z } from "zod";

import { inTransaction } from "./transaction";

const trackedRowsSchema = z.array(z.object({ tracked: z.boolean() }));
const versionRowsSchema = z.array(
  z.object({ version: z.coerce.number().int().positive() }),
);

/** The migrated schema version. A database without version records is at 1. */
export const getSchemaVersion = Effect.gen(function* () {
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
}).pipe(inTransaction, Effect.withSpan("db.schema_version.get"));
