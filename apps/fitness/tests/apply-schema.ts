import type postgres from "postgres";
import { schemaSql } from "../scripts/schema-sql";

/** Applies schema.sql to the schema the connection creates tables in. */
export async function applySchema(sql: postgres.Sql | postgres.TransactionSql) {
  const [row] = await sql`SELECT current_schema() AS schema`;
  await sql.unsafe(await schemaSql(String(row?.schema)));
}
