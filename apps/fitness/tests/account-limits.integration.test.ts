import { applySchema } from "./apply-schema";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { database } from "../src/server/db";
import {
  AccountLimitReached,
  accountUsage,
  changeHealth,
  changeOnce,
  claimSequence,
  InstallationLimitReached,
  installationMarkLimit,
  saveRecord,
  setAccountBudgetForTests,
} from "../src/server/store";
import {
  accountReportLimit,
  ReportRuleError,
  saveIllustrationReport,
} from "../src/server/illustration-reports";
import {
  defaultSettings,
  localDate,
  settingsId,
} from "@bent/fitness-contracts/domain";
import type { Mutation } from "@bent/fitness-contracts/domain";
import { guides } from "@bent/fitness-contracts/guides";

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
      "fitness_illustration_reports",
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
async function fillBudget(account: string, room = 0, reserveBytes = 0) {
  restore();
  restore = setAccountBudgetForTests({
    bytes: (await accountUsage(account)) + room,
    reserveBytes,
  });
}
const full =
  "This account has used its storage. Remove records you no longer need, then try again.";

test.skipIf(!configured)(
  "an account at its budget can remove records, and each removal frees space",
  async () => {
    const account = owner();
    const kept = crypto.randomUUID();
    const weighIn = crypto.randomUUID();
    await save(account, meal("x".repeat(160)), kept);
    const spare = crypto.randomUUID();
    await save(account, meal("w".repeat(160)), spare);
    await save(
      account,
      { kind: "weight", date: "2026-01-05", kg: 80 },
      weighIn,
    );
    await fillBudget(account);
    const refused = save(account, meal("Rice"));
    await expect(refused).rejects.toBeInstanceOf(AccountLimitReached);
    await expect(refused).rejects.toThrow(full);
    await expect(save(account, meal("z".repeat(160)), kept, 1)).rejects.toThrow(
      full,
    );
    // Each removal frees more than it stores, even for the smallest record.
    for (const id of [weighIn, kept, spare]) {
      const before = await accountUsage(account);
      expect(await save(account, null, id, 1)).toMatchObject({
        status: "saved",
      });
      expect(await accountUsage(account)).toBeLessThan(before);
    }
  },
);

test.skipIf(!configured)(
  "saving settings for the first time may use the reserve, and only the reserve",
  async () => {
    const account = owner();
    await save(account, meal("Oats"));
    const settings = defaultSettings(localDate("UTC"), "UTC");
    await fillBudget(account, 0, 0);
    await expect(save(account, settings, settingsId)).rejects.toThrow(full);
    await fillBudget(account, 0, 1024 * 1024);
    expect(await save(account, settings, settingsId)).toMatchObject({
      status: "saved",
    });
    // Later settings changes that grow the account use only the budget.
    await expect(
      save(
        account,
        { ...settings, timezone: "Australia/Brisbane" },
        settingsId,
        1,
      ),
    ).rejects.toThrow(full);
  },
);

test.skipIf(!configured)(
  "removing a missing record keeps a receipt, so retrying it replays",
  async () => {
    const account = owner();
    const id = crypto.randomUUID();
    const removal = {
      operationId: crypto.randomUUID(),
      id,
      revision: 0,
      data: null,
    };
    expect(await saveRecord(account, removal)).toMatchObject({
      status: "saved",
      record: null,
    });
    // The record is created afterwards, but the retry still gets the first reply.
    await save(account, meal("Oats"), id, 1);
    expect(await saveRecord(account, removal)).toMatchObject({
      status: "saved",
      record: null,
      replayed: { current: { id } },
    });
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
    // A change that frees space, such as an assistant removing entries,
    // may use the reserve.
    restore();
    restore = setAccountBudgetForTests({
      bytes: await accountUsage(account),
      reserveBytes: 1024,
    });
    await changeOnce(
      account,
      { id: crypto.randomUUID(), fingerprint: "test" },
      async () => ({ deleted: [] }),
      undefined,
      true,
    );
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
  "an account keeps sequence marks for a limited number of installations",
  async () => {
    const account = owner();
    const first = crypto.randomUUID();
    expect(await claimSequence(account, first, 1)).toBe(true);
    const sql = database();
    await sql`INSERT INTO fitness_device_sequences(owner_id, installation_id, max_seen) SELECT ${account}, gen_random_uuid(), 1 FROM generate_series(2, ${installationMarkLimit})`;
    await expect(
      claimSequence(account, crypto.randomUUID(), 1),
    ).rejects.toBeInstanceOf(InstallationLimitReached);
    // A known installation can still send a higher sequence.
    expect(await claimSequence(account, first, 2)).toBe(true);
  },
);

test.skipIf(!configured)(
  "an account keeps a limited number of illustration reports",
  async () => {
    const account = owner();
    const squat = guides.find((guide) => guide.id === "squat");
    if (!squat) throw new Error("The squat guide is missing.");
    const report = {
      exercise: "squat",
      revision: squat.revision,
      reason: "body" as const,
    };
    await saveIllustrationReport(account, report);
    const sql = database();
    await sql`INSERT INTO fitness_illustration_reports(owner_id,exercise,revision,reason,note,status,resolved_at) SELECT ${account}, 'squat', ${squat.revision}, 'body', '', 'resolved', now() FROM generate_series(2, ${accountReportLimit})`;
    // Updating the open report adds nothing, so it is still allowed.
    expect(await saveIllustrationReport(account, report)).toEqual({
      status: "updated",
    });
    await sql`UPDATE fitness_illustration_reports SET status='resolved', resolved_at=now() WHERE owner_id=${account}`;
    const refused = saveIllustrationReport(account, report);
    await expect(refused).rejects.toBeInstanceOf(ReportRuleError);
    await expect(refused).rejects.toThrow(
      `This account has sent ${accountReportLimit} illustration reports, the most it can.`,
    );
  },
);
