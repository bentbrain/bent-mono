import { applySchema } from "./apply-schema";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { database } from "../src/server/db";
import {
  AccountLimitReached,
  saveRecord,
  setAccountLimitsForTests,
} from "../src/server/store";
import type { Mutation } from "@bent/fitness-contracts/domain";

const configured = Boolean(process.env.FITNESS_TEST_DATABASE_URL);
if (process.env.CI && !configured)
  throw new Error("FITNESS_TEST_DATABASE_URL is required in CI.");
if (configured)
  process.env.DATABASE_URL = process.env.FITNESS_TEST_DATABASE_URL;
const owners: string[] = [];
function owner() {
  const id = "integration:" + crypto.randomUUID();
  owners.push(id);
  return id;
}
let restore = () => {};
beforeAll(async () => {
  if (configured) await applySchema(database());
});
afterEach(() => restore());
afterAll(async () => {
  if (!configured) return;
  const sql = database();
  for (const id of owners) {
    await sql`DELETE FROM fitness_operations WHERE owner_id=${id}`;
    await sql`DELETE FROM fitness_records WHERE owner_id=${id}`;
    await sql`DELETE FROM fitness_accounts WHERE owner_id=${id}`;
  }
});
function meal(name: string): NonNullable<Mutation["data"]> {
  return { kind: "meal", date: "2026-01-05", name, protein: 30, calories: 500 };
}
function save(
  account: string,
  data: Mutation["data"],
  id: string = crypto.randomUUID(),
  revision = 0,
) {
  return saveRecord(account, {
    operationId: crypto.randomUUID(),
    id,
    revision,
    data,
  });
}
const storageFull =
  "This account has reached its storage limit. Delete records you no longer need, then try again.";
const dailyFull =
  "This account has reached today's limit for saved changes. Try again tomorrow.";

test.skipIf(!configured)(
  "an account at its record allowance can edit and delete, and deleting frees room",
  async () => {
    restore = setAccountLimitsForTests({ records: 2 });
    const account = owner();
    const first = crypto.randomUUID();
    await save(account, meal("Oats"), first);
    await save(account, meal("Rice"));
    const refused = save(account, meal("Toast"));
    await expect(refused).rejects.toBeInstanceOf(AccountLimitReached);
    await expect(refused).rejects.toThrow(storageFull);
    expect(await save(account, meal("Oats and honey"), first, 1)).toMatchObject(
      { status: "saved" },
    );
    expect(await save(account, null, first, 2)).toMatchObject({
      status: "saved",
    });
    expect(await save(account, meal("Toast"))).toMatchObject({
      status: "saved",
    });
  },
);

test.skipIf(!configured)(
  "an account at its storage allowance can shrink a record but not grow one",
  async () => {
    const account = owner();
    const id = crypto.randomUUID();
    await save(account, meal("x".repeat(80)), id);
    const [row] =
      await database()`SELECT pg_column_size(data) AS bytes FROM fitness_records WHERE owner_id=${account} AND id=${id}`;
    restore = setAccountLimitsForTests({ recordBytes: Number(row?.bytes) });
    await expect(save(account, meal("y".repeat(160)), id, 1)).rejects.toThrow(
      storageFull,
    );
    await expect(save(account, meal("Rice"))).rejects.toThrow(storageFull);
    expect(await save(account, meal("Oats"), id, 1)).toMatchObject({
      status: "saved",
    });
  },
);

test.skipIf(!configured)(
  "daily allowances refuse further saves but allow deletions",
  async () => {
    restore = setAccountLimitsForTests({ dailySaves: 2 });
    const account = owner();
    const id = crypto.randomUUID();
    await save(account, meal("Oats"), id);
    await save(account, meal("Rice"));
    await expect(save(account, meal("Toast"))).rejects.toThrow(dailyFull);
    await expect(save(account, meal("Oats again"), id, 1)).rejects.toThrow(
      dailyFull,
    );
    expect(await save(account, null, id, 1)).toMatchObject({
      status: "saved",
    });
    // Saves older than a day no longer count.
    await database()`UPDATE fitness_operations SET created_at = now() - interval '25 hours' WHERE owner_id=${account}`;
    expect(await save(account, meal("Toast"))).toMatchObject({
      status: "saved",
    });
  },
);

test.skipIf(!configured)(
  "the daily byte allowance counts what the day's saves stored",
  async () => {
    const account = owner();
    await save(account, meal("x".repeat(160)));
    const sql = database();
    const [day] =
      await sql`SELECT sum(pg_column_size(result)) AS bytes FROM fitness_operations WHERE owner_id=${account}`;
    const [small] =
      await sql`SELECT pg_column_size(${sql.json(meal("Rice"))}::jsonb) AS bytes`;
    restore = setAccountLimitsForTests({
      dailyBytes: Number(day?.bytes) + Number(small?.bytes),
    });
    await expect(save(account, meal("y".repeat(160)))).rejects.toThrow(
      dailyFull,
    );
    expect(await save(account, meal("Rice"))).toMatchObject({
      status: "saved",
    });
  },
);
