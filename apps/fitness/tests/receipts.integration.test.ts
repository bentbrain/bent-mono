/**
 * Receipts keep a repeated save from applying twice. A record save's
 * receipt keeps its status and revision, and an assistant request's keeps
 * its result for `receiptRetentionDays`, then a marker. These tests run in
 * a schema of their own, so the compaction script's counts cover only
 * their synthetic accounts.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import {
  defaultSettings,
  localDate,
  recordSchema,
  resultSchema,
  settingsId,
} from "@bent/fitness-contracts/domain";
import type { Mutation, RecordEntry } from "@bent/fitness-contracts/domain";
import type { PendingQuery, Row, TransactionSql } from "postgres";
import { Pool } from "../src/server/db";
import { grantConnection } from "../src/server/auth";
import type { AgentAccess, AgentConnection } from "../src/server/auth";
import { createFitnessMcpServer } from "../src/server/mcp";
import {
  changeOnce,
  compactAccountReceipts,
  compactEarlierMarkers,
  compactionCandidates,
  loadRecords,
  receiptRetentionDays,
  saveRecord,
} from "../src/server/store";
import { compactAllReceipts, receiptCounts } from "../scripts/compact-receipts";
import { applySchema } from "./apply-schema";
import { isolatedSchema } from "./isolated-schema";
import { build20, build35 } from "./fixtures/shipped-builds/save-replies";

const configured = Boolean(process.env.FITNESS_TEST_DATABASE_URL);
if (process.env.CI && !configured)
  throw new Error("FITNESS_TEST_DATABASE_URL is required in CI.");
if (configured)
  process.env.DATABASE_URL = process.env.FITNESS_TEST_DATABASE_URL;
const isolated = isolatedSchema("fitness_receipts");
beforeAll(async () => {
  if (!configured) return;
  await isolated.create();
  await applySchema(isolated.pool());
});
afterAll(async () => {
  if (configured) await isolated.drop();
});

const timezone = "Australia/Brisbane";
const today = localDate(timezone);
const key = () => crypto.randomUUID();
const sql = () => isolated.pool();
const shipped = [
  ["build 20", build20(recordSchema)],
  ["build 35", build35(recordSchema)],
] as const;
const expired = `Fitness saved this request more than ${receiptRetentionDays} days ago and answers retries with its result for ${receiptRetentionDays} days. Check the entries in Fitness, and send a new request ID to make another change.`;
const savedEarlier =
  "An earlier version of Fitness saved this request. Check the entry in Fitness before sending it again.";

async function account() {
  const owner = "integration:" + key();
  await saveRecord(owner, {
    operationId: key(),
    id: settingsId,
    revision: 0,
    data: defaultSettings(today, timezone),
  });
  return owner;
}
async function receipt(owner: string, id: string) {
  const [row] =
    await sql()`SELECT fingerprint, result FROM fitness_operations WHERE owner_id=${owner} AND id=${id}`;
  return z
    .object({
      fingerprint: z.string(),
      result: z.record(z.string(), z.unknown()),
    })
    .parse(row);
}
/** Moves every receipt of the account back past the retention window. */
async function age(owner: string) {
  await sql()`UPDATE fitness_operations SET created_at = created_at - make_interval(days => ${receiptRetentionDays + 1}) WHERE owner_id=${owner}`;
}
async function compactAll(owner: string) {
  while ((await compactAccountReceipts(owner, 100)) > 0);
}
/** A reply as the iPhone app receives it. */
const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
/**
 * Checks that both shipped builds read `reply` to `request` and keep
 * `current` as the record, settling the queued change.
 */
function shippedKeep(
  request: Mutation,
  reply: unknown,
  current: RecordEntry | null,
  held: RecordEntry[],
) {
  for (const [name, build] of shipped) {
    const parsed = build.resultSchema.parse(wire(reply));
    if (parsed.status !== "saved") throw new Error(`${name} read a conflict`);
    const after = build.acknowledgedRecords(held, request, parsed);
    expect(after.settled).toBeTrue();
    expect(after.records.find((r) => r.id === request.id) ?? null).toEqual(
      current,
    );
  }
}
/**
 * How the release before this one answers a replay from a stored receipt:
 * it parses the receipt as a reply and adds the record as it is now.
 */
function earlierReplay(stored: unknown, current: RecordEntry | null) {
  const earlier = resultSchema.parse(stored);
  if (earlier.status !== "saved") return earlier;
  return {
    status: "saved",
    record: earlier.record,
    replayed: { current },
    contract: 4,
  };
}

test.skipIf(!configured)(
  "a repeated record save or removal answers with the record as it is now, before and after compaction",
  async () => {
    const owner = await account();
    const id = key();
    const meal = {
      kind: "meal" as const,
      date: today,
      name: "Oats",
      calories: 400,
      protein: 20,
    };
    const create = { operationId: key(), id, revision: 0, data: meal };
    const first = await saveRecord(owner, create);
    if (first.status !== "saved" || !first.record)
      throw new Error("Expected a saved meal.");
    const saved = first.record;
    expect(first.first).toBeTrue();
    // The receipt keeps no copy of the meal.
    expect((await receipt(owner, create.operationId)).result).toEqual({
      status: "saved",
      record: null,
      revision: 1,
      deleted: false,
    });
    // The record is sent once, in `replayed`.
    expect(await saveRecord(owner, create)).toEqual({
      status: "saved",
      record: null,
      replayed: { current: saved },
      contract: 4,
    });
    shippedKeep(create, await saveRecord(owner, create), saved, []);

    // The release in production keeps the saved record in the receipt.
    const edit = {
      operationId: key(),
      id,
      revision: 1,
      data: { ...meal, calories: 450 },
    };
    const edited = await saveRecord(owner, edit);
    if (edited.status !== "saved" || !edited.record)
      throw new Error("Expected an edited meal.");
    await sql()`UPDATE fitness_operations SET result=${sql().json({ status: "saved", record: edited.record })} WHERE owner_id=${owner} AND id=${edit.operationId}`;
    const replays = async (current: RecordEntry | null) => {
      for (const request of [create, edit]) {
        const reply = await saveRecord(owner, request);
        expect(reply).toEqual({
          status: "saved",
          record: null,
          replayed: { current },
          contract: 4,
        });
        shippedKeep(request, reply, current, [saved]);
      }
    };
    await replays(edited.record);
    await compactAll(owner);
    expect((await receipt(owner, edit.operationId)).result).toEqual({
      status: "saved",
      record: null,
      revision: 2,
      deleted: false,
    });
    await replays(edited.record);

    const remove = { operationId: key(), id, revision: 2, data: null };
    expect(await saveRecord(owner, remove)).toMatchObject({
      status: "saved",
      record: null,
      first: true,
    });
    expect((await receipt(owner, remove.operationId)).result).toEqual({
      status: "saved",
      record: null,
      revision: 3,
      deleted: true,
    });
    await replays(null);
    shippedKeep(remove, await saveRecord(owner, remove), null, [edited.record]);
    // A changed request under a used ID is still refused.
    await expect(saveRecord(owner, { ...remove, revision: 3 })).rejects.toThrow(
      "already used",
    );

    // The release before this one reads every compact receipt as a saved
    // reply, which both shipped builds settle with the current record.
    for (const request of [create, edit, remove]) {
      const reply = earlierReplay(
        (await receipt(owner, request.operationId)).result,
        null,
      );
      expect(reply).toMatchObject({ status: "saved", record: null });
      shippedKeep(request, reply, null, [edited.record]);
    }
    expect(await loadRecords(owner)).toHaveLength(1);
  },
);

const toolResult = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  structuredContent: z.unknown().optional(),
});
const full: AgentAccess = {
  read: true,
  write: true,
  targets: false,
  plan: false,
};
const writeOnly: AgentAccess = { ...full, read: false };
async function connect(
  owner: string,
  access: AgentAccess & Partial<AgentConnection> = full,
  connectionId = "test:receipts",
) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([
    createFitnessMcpServer(owner, { connectionId, ...access }).connect(
      serverSide,
    ),
    client.connect(clientSide),
  ]);
  const invoke = async (name: string, args: Record<string, unknown>) =>
    toolResult.parse(await client.callTool({ name, arguments: args }));
  return {
    async call(name: string, args: Record<string, unknown>) {
      const result = await invoke(name, args);
      if (result.isError)
        throw new Error(result.content.find((c) => c.type === "text")?.text);
      return z.record(z.string(), z.unknown()).parse(result.structuredContent);
    },
    async failure(name: string, args: Record<string, unknown>) {
      const result = await invoke(name, args);
      expect(result.isError).toBeTrue();
      return result.content.find((c) => c.type === "text")?.text ?? "";
    },
  };
}
function receiptId(seed: string) {
  const hex = createHash("sha256").update(seed).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
const connectionReceipt = (connectionId: string, requestId: string) =>
  receiptId(JSON.stringify(["fitness-agent", connectionId, requestId]));
const fingerprint = (value: object) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const meals = (name: string) => ({
  requestId: key(),
  date: today,
  meals: [
    { name, calories: 300, protein: 20 },
    { name: `${name} coffee`, calories: 5, protein: 0 },
  ],
});
const added = z.object({ added: z.array(z.object({ id: z.string() })) });

test.skipIf(!configured)(
  "an assistant's exact retry gets its first result within the window, then fails without saving again",
  async () => {
    const owner = await account();
    const reader = await connect(owner);
    const writer = await connect(owner, writeOnly, "test:receipts-writer");
    const read = meals("Toast");
    const written = meals("Eggs");
    const readResult = await reader.call("fitness_add_meals", read);
    const writeResult = await writer.call("fitness_add_meals", written);
    // Each receipt keeps the half of the result its connection reads.
    const readReceipt = await receipt(
      owner,
      connectionReceipt("test:receipts", read.requestId),
    );
    expect(readReceipt.result.receipt).toEqual({});
    expect(readReceipt.result.full).toEqual(readResult);
    const writeReceipt = await receipt(
      owner,
      connectionReceipt("test:receipts-writer", written.requestId),
    );
    expect(writeReceipt.result.full).toEqual({});
    expect(writeReceipt.result.receipt).toEqual(writeResult);
    // Exact retries within the window return the first result.
    const before = await loadRecords(owner);
    expect(await reader.call("fitness_add_meals", read)).toEqual(readResult);
    expect(await writer.call("fitness_add_meals", written)).toEqual(
      writeResult,
    );
    // A save compacts nothing inside the window.
    await compactAll(owner);
    expect(await reader.call("fitness_add_meals", read)).toEqual(readResult);

    await age(owner);
    // Past the window, a retry fails before compaction reaches the receipt.
    expect(await reader.failure("fitness_add_meals", read)).toBe(expired);
    expect(await writer.failure("fitness_add_meals", written)).toBe(expired);
    await compactAll(owner);
    const marker = await receipt(
      owner,
      connectionReceipt("test:receipts", read.requestId),
    );
    expect(marker.fingerprint).toBe(readReceipt.fingerprint);
    expect(marker.result).toMatchObject({ compacted: true });
    expect(marker.result.full).toBeUndefined();
    expect(await reader.failure("fitness_add_meals", read)).toBe(expired);
    expect(await writer.failure("fitness_add_meals", written)).toBe(expired);
    expect(
      await reader.failure("fitness_add_meals", {
        ...read,
        meals: [{ name: "Other", calories: 1, protein: 0 }],
      }),
    ).toBe(
      "This request ID was already used for a different change. Use a new request ID.",
    );
    expect(await loadRecords(owner)).toEqual(before);
    // The release before this one can't read a marker as a result, so its
    // retry fails too, without saving.
    expect(
      z
        .object({
          full: z.record(z.string(), z.json()),
          receipt: z.record(z.string(), z.json()),
        })
        .safeParse(marker.result).success,
    ).toBeFalse();
  },
);

test.skipIf(!configured)(
  "undo keeps working after compaction, and an old undo request never runs again",
  async () => {
    const owner = await account();
    const assistant = await connect(owner);
    const firstBatch = added.parse(
      await assistant.call("fitness_add_meals", meals("Porridge")),
    );
    const undo = { requestId: key() };
    expect(await assistant.call("fitness_undo_last_addition", undo)).toEqual({
      removed: firstBatch.added.map(({ id }) => id),
    });
    const secondBatch = added.parse(
      await assistant.call("fitness_add_meals", meals("Rice")),
    );
    await age(owner);
    await compactAll(owner);
    // Only the connection's newest batch keeps its entries for undo.
    const batchReceipt = async (batch: z.infer<typeof added>) => {
      const [row] = await sql()`
        SELECT result FROM fitness_operations
        WHERE owner_id=${owner} AND result->'undo'->'entries'->0->>'id' = ${batch.added[0]?.id ?? ""}`;
      return row;
    };
    expect(await batchReceipt(firstBatch)).toBeUndefined();
    expect((await batchReceipt(secondBatch))?.result).toMatchObject({
      compacted: true,
      undo: { connectionId: "test:receipts" },
    });
    // Replaying the first undo must not remove the newer batch (S11).
    expect(await assistant.failure("fitness_undo_last_addition", undo)).toBe(
      expired,
    );
    const present = async (batch: z.infer<typeof added>) => {
      const ids = new Set((await loadRecords(owner)).map(({ id }) => id));
      return batch.added.every(({ id }) => ids.has(id));
    };
    expect(await present(secondBatch)).toBeTrue();
    // A newer batch, even one already undone, stays the newest. The second
    // batch's marker kept its entries but never answers undo again.
    const thirdBatch = added.parse(
      await assistant.call("fitness_add_meals", meals("Soup")),
    );
    // The new batch compacts the second batch's marker as it saves.
    expect(await batchReceipt(secondBatch)).toBeUndefined();
    expect(
      await assistant.call("fitness_undo_last_addition", {
        requestId: key(),
      }),
    ).toEqual({ removed: thirdBatch.added.map(({ id }) => id) });
    await age(owner);
    await compactAll(owner);
    expect((await batchReceipt(thirdBatch))?.result).toMatchObject({
      compacted: true,
      undo: { undone: true },
    });
    // The second batch's marker gave up its entries once replaced.
    expect(await batchReceipt(secondBatch)).toBeUndefined();
    expect(
      await assistant.failure("fitness_undo_last_addition", {
        requestId: key(),
      }),
    ).toContain("no recent addition");
    expect(await present(secondBatch)).toBeTrue();
    // The newest batch's marker keeps its entries, so undo removes it once.
    const fourthBatch = added.parse(
      await assistant.call("fitness_add_meals", meals("Salad")),
    );
    await age(owner);
    await compactAll(owner);
    expect(
      await assistant.call("fitness_undo_last_addition", {
        requestId: key(),
      }),
    ).toEqual({ removed: fourthBatch.added.map(({ id }) => id) });
    expect(
      await assistant.failure("fitness_undo_last_addition", {
        requestId: key(),
      }),
    ).toContain("no recent addition");
    expect(await present(secondBatch)).toBeTrue();
  },
);

test.skipIf(!configured)(
  "receipts from earlier releases keep refusing a repeat once compacted",
  async () => {
    const owner = await account();
    const input = {
      date: today,
      meals: [{ name: "Key lunch", calories: 310, protein: 21 }],
    };
    const result = { date: today, added: [] };
    // An API key's receipt from before receipts named the connection
    // answers its exact retry inside the window.
    const keyConnection = "api_key:receipts_key";
    const keyed = await connect(owner, full, keyConnection);
    const keyedRequest = key();
    await changeOnce(
      owner,
      {
        id: connectionReceipt(keyConnection, keyedRequest),
        fingerprint: fingerprint({ tool: "add_meals", input, read: true }),
      },
      async () => ({ full: result, receipt: result }),
    );
    expect(
      await keyed.call("fitness_add_meals", {
        ...input,
        requestId: keyedRequest,
      }),
    ).toEqual(result);
    // An OAuth application's receipt from then never answers.
    const applicationAccess = {
      ...full,
      ...grantConnection("receipts_client", full),
    };
    const application = await connect(owner, applicationAccess);
    const applicationRequest = key();
    await changeOnce(
      owner,
      {
        id: connectionReceipt(
          "oauth_token:receipts_client",
          applicationRequest,
        ),
        fingerprint: fingerprint({ tool: "add_meals", input, read: true }),
      },
      async () => ({ full: result, receipt: result }),
    );
    // A receipt from before request IDs had a connection.
    const legacyRequest = key();
    await changeOnce(
      owner,
      {
        id: receiptId(`fitness-agent:${legacyRequest}`),
        fingerprint: fingerprint({ tool: "add_meals", input }),
      },
      async () => ({ full: result, receipt: result }),
    );
    const before = await loadRecords(owner);
    await age(owner);
    await compactAll(owner);
    expect(
      await keyed.failure("fitness_add_meals", {
        ...input,
        requestId: keyedRequest,
      }),
    ).toBe(expired);
    expect(
      await application.failure("fitness_add_meals", {
        ...input,
        requestId: applicationRequest,
      }),
    ).toBe(savedEarlier);
    expect(
      await keyed.failure("fitness_add_meals", {
        ...input,
        requestId: legacyRequest,
      }),
    ).toBe(savedEarlier);
    expect(await loadRecords(owner)).toEqual(before);
  },
);

test.skipIf(!configured)(
  "saves and the script compact receipts in bounded batches, oldest first, and a second run changes nothing",
  async () => {
    const pool = new Pool(sql(), isolated.schema);
    const owner = await account();
    const other = await account();
    // Receipts the release in production wrote: 45 record saves with a
    // copy of the saved record, and assistant results inside and past the
    // window.
    const workout = {
      id: key(),
      revision: 1,
      data: {
        kind: "meal",
        date: today,
        name: "Synthetic",
        calories: 1,
        protein: 1,
      },
      updatedAt: new Date().toISOString(),
    };
    const write = async (
      who: string,
      count: number,
      result: Parameters<ReturnType<typeof sql>["json"]>[0],
      daysAgo: number,
    ) => {
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        const id = key();
        ids.push(id);
        await sql()`INSERT INTO fitness_operations(owner_id,id,fingerprint,result,created_at)
          VALUES(${who},${id},'synthetic',${sql().json(result)},now() - make_interval(days => ${daysAgo}, secs => ${count - i}))`;
      }
      return ids;
    };
    const records = await write(
      owner,
      45,
      { status: "saved", record: workout },
      2,
    );
    const old = await write(
      owner,
      5,
      { full: { day: "x".repeat(500) }, receipt: {} },
      receiptRetentionDays + 2,
    );
    const recent = await write(
      owner,
      3,
      { full: { day: "x".repeat(500) }, receipt: {} },
      1,
    );
    await write(
      other,
      12,
      { status: "saved", record: workout },
      receiptRetentionDays + 5,
    );
    const counted = await receiptCounts(pool);
    expect(counted).toMatchObject({ compactable: 62, accounts: 2 });
    expect(counted.compacted_bytes).toBeLessThan(counted.bytes);

    // One save compacts at most 20 of the account's receipts, oldest
    // first: the assistant results past the window, then record saves.
    await saveRecord(owner, {
      operationId: key(),
      id: key(),
      revision: 0,
      data: { kind: "weight", date: today, kg: 70 },
    });
    const compactedIds = new Set(
      (
        await sql()`SELECT id FROM fitness_operations WHERE owner_id=${owner} AND NOT coalesce(jsonb_typeof(result->'record') = 'object' OR result ? 'full', false)`
      ).map((row) => String(row.id)),
    );
    for (const id of old) expect(compactedIds.has(id)).toBeTrue();
    for (const id of recent) expect(compactedIds.has(id)).toBeFalse();
    expect(records.filter((id) => compactedIds.has(id))).toHaveLength(15);
    expect(await receiptCounts(pool)).toMatchObject({
      compactable: 42,
      accounts: 2,
    });

    // The script compacts the rest in batches, and stops on an empty run.
    expect(await compactAllReceipts(pool, 10)).toEqual({
      accounts: 2,
      compacted: 42,
    });
    const after = await receiptCounts(pool);
    expect(after).toMatchObject({ compactable: 0, accounts: 0 });
    expect(after.bytes).toBe(after.compacted_bytes);
    expect(await compactAllReceipts(pool, 10)).toEqual({
      accounts: 0,
      compacted: 0,
    });
    // Assistant results inside the window keep their result.
    for (const id of recent)
      expect((await receipt(owner, id)).result.full).toEqual({
        day: "x".repeat(500),
      });
  },
);

test.skipIf(!configured)(
  "the backfill takes the owner's locks in the order account deletion does",
  async () => {
    const owner = await account();
    await sql()`INSERT INTO fitness_operations(owner_id,id,fingerprint,result)
      VALUES(${owner},${key()},'synthetic',${sql().json({ status: "saved", record: { id: key(), revision: 1, data: {}, updatedAt: "" } })})`;
    let compacting: Promise<number> | undefined;
    await sql().begin(async (deletion) => {
      // Account deletion holds the owner's advisory lock, then deletes
      // receipts and the account row.
      await deletion`SELECT pg_advisory_xact_lock(hashtextextended(${owner}, 171141942))`;
      await deletion`SELECT 1 FROM fitness_operations WHERE owner_id=${owner} FOR UPDATE`;
      compacting = compactAccountReceipts(owner, 10);
      await Bun.sleep(200);
      // The backfill waits on the advisory lock without holding the row.
      const [row] =
        await deletion`SELECT 1 AS held FROM fitness_accounts WHERE owner_id=${owner} FOR UPDATE NOWAIT`;
      expect(row?.held).toBe(1);
    });
    expect(await compacting).toBe(1);
  },
);

test.skipIf(!configured)(
  "finding receipts to compact reads only receipts it can compact",
  async () => {
    const pool = new Pool(sql(), isolated.schema);
    const owners = [await account(), await account()];
    // Receipts no save can compact: recent assistant additions that carry
    // an undo batch, and plan proposals from a release before `keep`,
    // whose results stay past the window.
    for (const owner of owners) {
      await sql()`INSERT INTO fitness_operations(owner_id,id,fingerprint,result,created_at)
        SELECT ${owner}, gen_random_uuid(), 'synthetic',
          jsonb_build_object('full', jsonb_build_object('added', n), 'receipt', '{}'::jsonb,
            'undo', jsonb_build_object('connectionId', 'connection-' || (n % 2), 'ids', '[]'::jsonb)),
          now() - make_interval(secs => n)
        FROM generate_series(1, 4000) AS n`;
      await sql()`INSERT INTO fitness_operations(owner_id,id,fingerprint,result,created_at)
        SELECT ${owner}, gen_random_uuid(), 'synthetic',
          jsonb_build_object('full', jsonb_build_object('reviewUrl', 'https://fitness.bent.build/plan'),
            'receipt', jsonb_build_object('reviewUrl', 'https://fitness.bent.build/plan')),
          now() - make_interval(days => ${receiptRetentionDays + 2}, secs => n)
        FROM generate_series(1, 1000) AS n`;
      // Markers that keep the newest undo batch of 500 connections.
      await sql()`INSERT INTO fitness_operations(owner_id,id,fingerprint,result,created_at)
        SELECT ${owner}, gen_random_uuid(), 'synthetic',
          jsonb_build_object('compacted', true,
            'undo', jsonb_build_object('connectionId', 'kept-' || n, 'ids', '[]'::jsonb)),
          now() - make_interval(days => ${receiptRetentionDays + 3}, secs => n)
        FROM generate_series(1, 500) AS n`;
    }
    await sql()`ANALYZE fitness_operations`;
    type Node = {
      "Node Type": string;
      "Relation Name"?: string;
      "Actual Rows": number;
      "Actual Loops": number;
      "Rows Removed by Filter"?: number;
      "Rows Removed by Index Recheck"?: number;
      Plans?: Node[];
    };
    const read = (node: Node): number =>
      (node["Relation Name"] === "fitness_operations"
        ? node["Actual Rows"] * node["Actual Loops"] +
          (node["Rows Removed by Filter"] ?? 0) +
          (node["Rows Removed by Index Recheck"] ?? 0)
        : 0) + (node.Plans ?? []).reduce((sum, plan) => sum + read(plan), 0);
    const scans = (node: Node): string[] => [
      ...(node["Relation Name"] === "fitness_operations"
        ? [node["Node Type"]]
        : []),
      ...(node.Plans ?? []).flatMap(scans),
    ];
    const [owner = ""] = owners;
    const explain = (query: (tx: TransactionSql) => PendingQuery<Row[]>) =>
      pool.transaction(async (tx) => {
        const [row] = await tx`EXPLAIN (ANALYZE, FORMAT JSON) ${query(tx)}`;
        const plan = z
          .array(z.object({ Plan: z.custom<Node>() }))
          .parse(row?.["QUERY PLAN"])[0]?.Plan;
        if (!plan) throw new Error("EXPLAIN returned no plan.");
        return plan;
      });
    // A save looks for receipts to compact, and a new batch on a busy
    // connection clears that connection's earlier marker.
    for (const plan of [
      await explain((tx) => compactionCandidates(tx, owner, 20)),
      await explain((tx) =>
        compactEarlierMarkers(tx, owner, "connection-0", key()),
      ),
    ]) {
      expect(scans(plan)).not.toContain("Seq Scan");
      expect(read(plan)).toBe(0);
    }
    // The backfill also checks markers, and compacts none of these, since
    // each holds its connection's newest batch.
    expect(await compactAccountReceipts(owner, 20)).toBe(0);
  },
);
