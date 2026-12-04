/**
 * How Postgres runs receipt compaction on an account that holds most of
 * the receipts table, where it would otherwise read the whole account. It
 * runs in a schema of its own, so the table holds only this account.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { z } from "zod";
import {
  defaultSettings,
  localDate,
  settingsId,
} from "@bent/fitness-contracts/domain";
import { Pool } from "../src/server/db";
import {
  compactionUpdate,
  receiptRetentionDays,
  saveRecord,
} from "../src/server/store";
import { applySchema } from "./apply-schema";
import { isolatedSchema } from "./isolated-schema";

const configured = Boolean(process.env.FITNESS_TEST_DATABASE_URL);
if (process.env.CI && !configured)
  throw new Error("FITNESS_TEST_DATABASE_URL is required in CI.");
if (configured)
  process.env.DATABASE_URL = process.env.FITNESS_TEST_DATABASE_URL;
const isolated = isolatedSchema("fitness_receipt_plans");
beforeAll(async () => {
  if (!configured) return;
  await isolated.create();
  await applySchema(isolated.pool());
});
afterAll(async () => {
  if (configured) await isolated.drop();
});

type Node = {
  "Node Type": string;
  "Relation Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  Plans?: Node[];
};
/** Receipts each scan of the receipts table returned or filtered out. */
const read = (node: Node): number =>
  (node["Relation Name"] === "fitness_operations" &&
  node["Node Type"] !== "ModifyTable"
    ? node["Actual Rows"] * node["Actual Loops"] +
      (node["Rows Removed by Filter"] ?? 0)
    : 0) + (node.Plans ?? []).reduce((sum, plan) => sum + read(plan), 0);

test.skipIf(!configured)(
  "compacting one receipt reads only that receipt, however many the account keeps",
  async () => {
    const sql = isolated.pool();
    const owner = "integration:" + crypto.randomUUID();
    const timezone = "Australia/Brisbane";
    await saveRecord(owner, {
      operationId: crypto.randomUUID(),
      id: settingsId,
      revision: 0,
      data: defaultSettings(localDate(timezone), timezone),
    });
    await sql`INSERT INTO fitness_operations(owner_id,id,fingerprint,result,created_at)
      SELECT ${owner}, gen_random_uuid(), 'synthetic', '{"compacted":true}'::jsonb,
        now() - make_interval(days => ${receiptRetentionDays + 1}, secs => n)
      FROM generate_series(1, 4000) AS n`;
    const legacy = crypto.randomUUID();
    await sql`INSERT INTO fitness_operations(owner_id,id,fingerprint,result,created_at)
      VALUES(${owner},${legacy},'synthetic',${sql.json({ status: "saved", record: { id: crypto.randomUUID(), revision: 1, data: {}, updatedAt: "" } })},now() - interval '1 day')`;
    await sql`ANALYZE fitness_operations`;
    const plan = await new Pool(sql, isolated.schema).transaction(
      async (tx) => {
        const [row] =
          await tx`EXPLAIN (ANALYZE, FORMAT JSON) ${compactionUpdate(tx, owner, 20)}`;
        return z
          .array(z.object({ Plan: z.custom<Node>() }))
          .parse(row?.["QUERY PLAN"])[0]?.Plan;
      },
    );
    if (!plan) throw new Error("EXPLAIN returned no plan.");
    // The candidate from its index, and the receipt the update changes.
    expect(read(plan)).toBeLessThanOrEqual(2);
    const [row] =
      await sql`SELECT result FROM fitness_operations WHERE owner_id=${owner} AND id=${legacy}`;
    expect(row?.result).toMatchObject({ record: null, revision: 1 });
  },
);

test.skipIf(!configured)(
  "the backfill finds replaced undo markers without reading the account's other receipts",
  async () => {
    const sql = isolated.pool();
    const other = "integration:" + crypto.randomUUID();
    const owner = "integration:" + crypto.randomUUID();
    const timezone = "Australia/Brisbane";
    await saveRecord(owner, {
      operationId: crypto.randomUUID(),
      id: settingsId,
      revision: 0,
      data: defaultSettings(localDate(timezone), timezone),
    });
    await saveRecord(other, {
      operationId: crypto.randomUUID(),
      id: settingsId,
      revision: 0,
      data: defaultSettings(localDate(timezone), timezone),
    });
    // Recent additions on one connection, markers that keep the newest
    // batch of 500 others, and two older markers the busy connection
    // replaced.
    await sql`INSERT INTO fitness_operations(owner_id,id,fingerprint,result,created_at)
      SELECT ${owner}, gen_random_uuid(), 'synthetic',
        jsonb_build_object('full', '{}'::jsonb, 'receipt', '{}'::jsonb,
          'undo', jsonb_build_object('connectionId', 'busy', 'ids', '[]'::jsonb)),
        now() - make_interval(secs => n)
      FROM generate_series(1, 8000) AS n`;
    await sql`INSERT INTO fitness_operations(owner_id,id,fingerprint,result,created_at)
      SELECT ${owner}, gen_random_uuid(), 'synthetic',
        jsonb_build_object('compacted', true,
          'undo', jsonb_build_object('connectionId', 'kept-' || n, 'ids', '[]'::jsonb)),
        now() - make_interval(days => ${receiptRetentionDays + 3}, secs => n)
      FROM generate_series(1, 500) AS n`;
    await sql`INSERT INTO fitness_operations(owner_id,id,fingerprint,result,created_at)
      SELECT ${owner}, gen_random_uuid(), 'synthetic',
        jsonb_build_object('compacted', true,
          'undo', jsonb_build_object('connectionId', 'busy', 'ids', '[]'::jsonb)),
        now() - make_interval(days => ${receiptRetentionDays + 5}, secs => n)
      FROM generate_series(1, 2) AS n`;
    // Another account's compacted receipts, so the table holds more than
    // this account, as it does in production.
    await sql`INSERT INTO fitness_operations(owner_id,id,fingerprint,result,created_at)
      SELECT ${other}, gen_random_uuid(), 'synthetic', '{"compacted":true}'::jsonb,
        now() - make_interval(days => ${receiptRetentionDays + 1}, secs => n)
      FROM generate_series(1, 4000) AS n`;
    await sql`ANALYZE fitness_operations`;
    const plan = await new Pool(sql, isolated.schema).transaction(
      async (tx) => {
        const [row] =
          await tx`EXPLAIN (ANALYZE, FORMAT JSON) ${compactionUpdate(tx, owner, 20, true)}`;
        return z
          .array(z.object({ Plan: z.custom<Node>() }))
          .parse(row?.["QUERY PLAN"])[0]?.Plan;
      },
    );
    if (!plan) throw new Error("EXPLAIN returned no plan.");
    // The 502 markers, one newer-batch lookup each, and the two updated
    // receipts, but none of the 8,000 additions.
    expect(read(plan)).toBeLessThan(1500);
    const [left] =
      await sql`SELECT count(*)::int AS markers FROM fitness_operations WHERE owner_id=${owner} AND result->'undo'->>'connectionId'='busy' AND NOT (result ? 'full')`;
    expect(left?.markers).toBe(0);
  },
);
