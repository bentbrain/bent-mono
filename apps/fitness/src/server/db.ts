import postgres, { type Sql, type TransactionSql } from "postgres";
import { appContract } from "@bent/fitness-contracts";
import { ContractAhead, ContractUnavailable } from "./contract-errors";
import { contractGuardState, contractMissingState } from "./tables";
let connection: ReturnType<typeof postgres> | undefined;
/**
 * The process's one pool for DATABASE_URL, created on first use. Only
 * tests query it directly: Fitness reaches the database through
 * `transaction`, pinned to Fitness's schema.
 */
export function database() {
  if (connection) return connection;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("Database configuration is required.");
  const parsed = new URL(url);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  connection = postgres(url, {
    ssl: local ? false : "verify-full",
    max: 3,
    idle_timeout: 20,
    connect_timeout: 10,
    prepare: false,
    // Server notices could carry details of the database; none are shown.
    onnotice: () => undefined,
  });
  return connection;
}

const plainIdentifier = /^[a-z_][a-z0-9_]{0,62}$/;
let schemaForTests: string | undefined;
/**
 * The schema that holds Fitness's tables: FITNESS_DATABASE_SCHEMA, or
 * `public` when it is unset. It must be a plain lowercase identifier.
 */
export function databaseSchema() {
  if (schemaForTests) return schemaForTests;
  const schema = process.env.FITNESS_DATABASE_SCHEMA || "public";
  if (!plainIdentifier.test(schema))
    throw new Error(
      "FITNESS_DATABASE_SCHEMA must be a lowercase identifier of at most 63 letters, digits and underscores that doesn't start with a digit.",
    );
  return schema;
}

/**
 * A pool of connections that modules can query only through `transaction`.
 * `schema` is Fitness's schema on that database: FITNESS_DATABASE_SCHEMA,
 * or `public`, unless given.
 */
export class Pool {
  readonly #sql: Sql;
  readonly #schema: string | undefined;
  constructor(sql: Sql, schema?: string) {
    this.#sql = sql;
    this.#schema = schema;
  }
  /** Fitness's schema on this pool's database. */
  get schema() {
    return this.#schema ?? databaseSchema();
  }
  /** Runs `work` in a transaction on this pool, as `transaction` does. */
  async transaction<T>(
    work: (sql: TransactionSql) => Promise<T>,
    mode = "",
  ): Promise<T> {
    const schema = this.schema;
    if (!plainIdentifier.test(schema))
      throw new Error("Fitness's schema must be a lowercase identifier.");
    try {
      const { value } = await this.#sql.begin(mode, async (tx) => {
        schemas.set(tx, schema);
        // Both are sent with the first query of `work`, in the same round
        // trip, and last until the transaction ends. Statements without
        // parameters are the ones the driver sends without waiting.
        const setup = [
          tx.unsafe(
            `SET LOCAL search_path TO "${schema}", pg_catalog, pg_temp`,
          ),
          tx.unsafe(
            `SELECT set_config('fitness.contract', '${declaredContract}', true)`,
          ),
        ].map((statement) => {
          const sent = statement.execute();
          sent.catch(() => undefined);
          return sent;
        });
        try {
          return { value: await work(tx) };
        } finally {
          // When either fails, its error is the one worth reporting: every
          // statement after it fails because the transaction aborted.
          for (const sent of setup) await sent;
        }
      });
      return value;
    } catch (error) {
      // The write guard refuses code that declares an older contract than
      // the stored one, which means Fitness stores a newer contract than
      // this deployment understands, and every write while the stored
      // contract's row is missing.
      const code: unknown =
        error && typeof error === "object"
          ? Reflect.get(error, "code")
          : undefined;
      if (code === contractGuardState) throw new ContractAhead();
      if (code === contractMissingState) throw new ContractUnavailable();
      throw error;
    }
  }
  /** Closes the pool's connections. */
  end() {
    return this.#sql.end();
  }
}
/** The records contract every transaction declares, a whole number. */
const declaredContract = Number.isSafeInteger(appContract) ? appContract : 4;
const schemas = new WeakMap<TransactionSql, string>();
/** Fitness's schema in a transaction `transaction` opened. */
export function schemaIn(sql: TransactionSql) {
  const schema = schemas.get(sql);
  if (!schema)
    throw new Error("Fitness queries run in a transaction from transaction().");
  return schema;
}
/**
 * The Fitness table `name` in the transaction's schema, as an identifier
 * for a query: `"schema"."name"`. Every query names Fitness's tables this
 * way, so none falls through to a temporary table or another schema when
 * a table is missing or its schema can't be used.
 */
export function relation(sql: TransactionSql, name: string) {
  return sql(`${schemaIn(sql)}.${name}`);
}
/**
 * `relation` as text, for functions that take a table's name, such as
 * `has_table_privilege` and `to_regclass`, and for statements built as
 * text.
 */
export function relationName(sql: TransactionSql, name: string) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name))
    throw new Error("Fitness's table names are lowercase identifiers.");
  return `"${schemaIn(sql)}"."${name}"`;
}
/** The process's pool for DATABASE_URL, with Fitness's schema. */
export function processPool() {
  return new Pool(database());
}
/**
 * Runs `work` in a transaction on the process's pool. Its first
 * statements set the search_path to Fitness's schema, then pg_catalog,
 * then pg_temp, and declare the records contract this code understands
 * (`fitness.contract`), until it ends. Queries name Fitness's tables with
 * `relation`, qualified with its schema. The write guard in schema.sql
 * refuses writes to the guarded tables from a transaction that declares
 * an older contract than the stored one; that refusal is thrown as
 * `ContractAhead`. `mode` is the transaction's mode, such as `read only`.
 * Every query Fitness makes runs in one of these transactions.
 */
export function transaction<T>(
  work: (sql: TransactionSql) => Promise<T>,
  { mode = "", pool = processPool() }: { mode?: string; pool?: Pool } = {},
): Promise<T> {
  return pool.transaction(work, mode);
}

let replaced: { previous: typeof connection; schema?: string } | undefined;
function requireTests() {
  if (process.env.NODE_ENV !== "test")
    throw new Error("Only tests can replace the database.");
}
/**
 * Uses this pool in place of the process's own, for tests that run in a
 * schema of their own. Fitness's schema becomes `schema`, by default the
 * one the pool's connections set as their search_path, or else
 * FITNESS_DATABASE_SCHEMA. Outside tests it throws, so the database cannot
 * change at runtime.
 */
export function setDatabaseForTests(
  sql: ReturnType<typeof postgres>,
  schema = schemaOf(sql),
) {
  requireTests();
  replaced ??= { previous: connection, schema: schemaForTests };
  connection = sql;
  schemaForTests = schema;
}
function schemaOf(sql: Sql) {
  const path: unknown = sql.options.connection.search_path;
  return typeof path === "string" && plainIdentifier.test(path)
    ? path
    : undefined;
}
/** Restores the pool a test replaced. The test closes its own pool. */
export function resetDatabaseForTests() {
  requireTests();
  connection = replaced?.previous;
  schemaForTests = replaced?.schema;
  replaced = undefined;
}
