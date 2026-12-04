import { applySchema } from "./apply-schema";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { database } from "../src/server/db";
import {
  AccountLimitReached,
  accountUsage,
  changeHealth,
  changeOnce,
  claimSequence,
  saveRecord,
  setAccountBudgetForTests,
  unenrolledSequenceLimit,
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
afterEach(() => {
  restore();
  restore = () => {};
});
afterAll(async () => {
  if (!configured) return;
  const sql = database();
  for (const id of owners) {
    for (const table of [
      "fitness_health_samples",
      "fitness_device_sequences",
      "fitness_plan_proposals",
      "fitness_operations",
      "fitness_records",
    ])
      await sql`DELETE FROM ${sql(table)} WHERE owner_id=${id}`;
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
/** Limits the account to what it uses now, plus `room` bytes. */
async function fillBudget(account: string, room = 0) {
  restore();
  restore = setAccountBudgetForTests({
    bytes: (await accountUsage(account)) + room,
  });
}
const full =
  "This account has used its storage. Remove records you no longer need, then try again.";

test.skipIf(!configured)(
  "an account at its budget can remove records, and removing frees room",
  async () => {
    const account = owner();
    const kept = crypto.randomUUID();
    const removed = Array.from({ length: 4 }, () => crypto.randomUUID());
    await save(account, meal("x".repeat(160)), kept);
    for (const id of removed) await save(account, meal("y".repeat(160)), id);
    await fillBudget(account);
    const refused = save(account, meal("Rice"));
    await expect(refused).rejects.toBeInstanceOf(AccountLimitReached);
    await expect(refused).rejects.toThrow(full);
    await expect(save(account, meal("Oats"), kept, 1)).rejects.toThrow(full);
    // Each removal keeps a receipt, so a removal frees a record's data less
    // the receipt's size.
    for (const id of removed)
      expect(await save(account, null, id, 1)).toMatchObject({
        status: "saved",
      });
    expect(await save(account, meal("Rice"))).toMatchObject({
      status: "saved",
    });
  },
);

test.skipIf(!configured)(
  "removing a missing or already removed record stores nothing",
  async () => {
    const account = owner();
    const id = crypto.randomUUID();
    await save(account, meal("Oats"), id);
    await save(account, null, id, 1);
    const before = await accountUsage(account);
    expect(await save(account, null, crypto.randomUUID())).toMatchObject({
      status: "saved",
      record: null,
    });
    expect(await save(account, null, id, 2)).toMatchObject({
      status: "saved",
      record: null,
    });
    expect(await accountUsage(account)).toBe(before);
  },
);

test.skipIf(!configured)(
  "a request's receipt counts toward the budget even when it saves no record",
  async () => {
    const account = owner();
    await save(account, meal("Oats"));
    await fillBudget(account, 100);
    const answer = () =>
      changeOnce(
        account,
        { id: crypto.randomUUID(), fingerprint: "test" },
        async () => ({ meals: "x".repeat(400) }),
      );
    await expect(answer()).rejects.toThrow(full);
    const small = { id: crypto.randomUUID(), fingerprint: "test" };
    await changeOnce(account, small, async () => ({ ok: true }));
    // Repeating a request reads its receipt and stores nothing new.
    await fillBudget(account);
    expect(
      await changeOnce(account, small, async () => ({ ok: false })),
    ).toEqual({ ok: true });
  },
);

test.skipIf(!configured)(
  "Apple Health sample links count toward the budget",
  async () => {
    const account = owner();
    const id = crypto.randomUUID();
    await save(account, { kind: "weight", date: "2026-01-05", kg: 80 }, id);
    await fillBudget(account, 64 * 10);
    const link = (count: number) =>
      changeHealth(account, (change) =>
        change.link(
          Array.from({ length: count }, () => ({
            sample: crypto.randomUUID(),
            recordId: id,
            date: "2026-01-05",
            matched: true,
            revision: 1,
            distanceKm: null,
            minutes: null,
            planSessionId: null,
          })),
        ),
      );
    await expect(link(11)).rejects.toThrow(full);
    await link(10);
  },
);

test.skipIf(!configured)(
  "receipts and decided proposals past retention are removed with the next change",
  async () => {
    const account = owner();
    await save(account, meal("Oats"));
    const sql = database();
    await sql`INSERT INTO fitness_plan_proposals(owner_id,id,status,plan,created_at,decided_at) VALUES(${account},${crypto.randomUUID()},'replaced','{}'::jsonb, now() - interval '100 days', now() - interval '100 days'), (${account},${crypto.randomUUID()},'pending','{}'::jsonb, now() - interval '100 days', NULL)`;
    await sql`UPDATE fitness_operations SET created_at = now() - interval '91 days' WHERE owner_id=${account}`;
    await save(account, meal("Rice"));
    const [receipts] =
      await sql`SELECT count(*)::int AS n FROM fitness_operations WHERE owner_id=${account}`;
    const proposals =
      await sql`SELECT status FROM fitness_plan_proposals WHERE owner_id=${account}`;
    expect(receipts?.n).toBe(1);
    expect(proposals.map((p) => p.status)).toEqual(["pending"]);
  },
);

test.skipIf(!configured)(
  "installations that never enrolled keep a bounded number of sequence marks",
  async () => {
    const account = owner();
    for (let i = 0; i < unenrolledSequenceLimit + 5; i++)
      expect(await claimSequence(account, crypto.randomUUID(), 1)).toBe(true);
    const [marks] =
      await database()`SELECT count(*)::int AS n FROM fitness_device_sequences WHERE owner_id=${account}`;
    expect(marks?.n).toBe(unenrolledSequenceLimit);
  },
);
