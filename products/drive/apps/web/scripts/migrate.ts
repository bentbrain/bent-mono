import * as PgClient from "@effect/sql-pg/PgClient";
import { Config, Effect, Layer } from "effect";

import { strictTlsDatabaseUrl } from "../src/lib/config";
import { migrate } from "../src/lib/db/migrate";
import { readSchemaVersion } from "../src/lib/db/schema-version";

const DatabaseLive = Layer.unwrap(
  Config.Redacted("DATABASE_URL").pipe(
    Effect.map((url) => PgClient.layer({ url: strictTlsDatabaseUrl(url) })),
  ),
);

const program = Effect.gen(function* () {
  const before = yield* readSchemaVersion;
  yield* migrate;
  const after = yield* readSchemaVersion;
  console.log(`Database schema version ${before} -> ${after}.`);
});

Effect.runPromise(program.pipe(Effect.provide(DatabaseLive))).catch(
  (error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  },
);
