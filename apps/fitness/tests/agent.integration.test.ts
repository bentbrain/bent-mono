import { applySchema } from "./apply-schema";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import { database } from "../src/server/db";
import { agentAccess, grantConnection } from "../src/server/auth";
import type { AgentAccess, AgentConnection } from "../src/server/auth";
import { createFitnessMcpServer, instructions } from "../src/server/mcp";
import { advertisedScopes } from "../src/server/mcp-http";
import {
  BatchConflict,
  changeOnce,
  loadRecords,
  saveRecord,
} from "../src/server/store";
import { setMinimumAppContractForTests } from "../src/server/contract";
import { storeContractForTests } from "./stored-contract";
import {
  addDays,
  createWorkout,
  defaultSettings,
  localDate,
  mondayOf,
  regularSessionId,
  settingsId,
  settingsSchema,
} from "@bent/fitness-contracts/domain";
import { structuredRunSchema } from "@bent/fitness-contracts/running";
const configured = Boolean(process.env.FITNESS_TEST_DATABASE_URL);
if (process.env.CI && !configured)
  throw new Error("FITNESS_TEST_DATABASE_URL is required in CI.");
if (configured)
  process.env.DATABASE_URL = process.env.FITNESS_TEST_DATABASE_URL;
const ownerA = "integration:" + crypto.randomUUID(),
  ownerB = "integration:" + crypto.randomUUID(),
  ownerC = "integration:" + crypto.randomUUID(),
  searchOwner = "integration:" + crypto.randomUUID(),
  scheduleOwner = "integration:" + crypto.randomUUID(),
  summariesOwner = "integration:" + crypto.randomUUID(),
  identityOwner = "integration:" + crypto.randomUUID();
const timezone = "Australia/Brisbane";
const today = localDate(timezone);
beforeAll(async () => {
  if (!configured) return;
  await applySchema(database());
  await saveRecord(ownerA, {
    operationId: crypto.randomUUID(),
    id: settingsId,
    revision: 0,
    data: { ...defaultSettings(today, timezone), units: "lb" },
  });
  await saveRecord(ownerC, {
    operationId: crypto.randomUUID(),
    id: settingsId,
    revision: 0,
    data: defaultSettings(today, timezone),
  });
});
afterAll(async () => {
  if (!configured) return;
  const sql = database();
  for (const owner of [
    ownerA,
    ownerB,
    ownerC,
    searchOwner,
    scheduleOwner,
    summariesOwner,
    identityOwner,
  ]) {
    await sql`DELETE FROM fitness_operations WHERE owner_id=${owner}`;
    await sql`DELETE FROM fitness_records WHERE owner_id=${owner}`;
    await sql`DELETE FROM fitness_accounts WHERE owner_id=${owner}`;
  }
});

const meal = z.object({
  id: z.string(),
  revision: z.number(),
  name: z.string(),
  calories: z.number(),
  protein: z.number(),
});
const amounts = z.object({ calories: z.number(), protein: z.number() });
const food = z.object({
  meals: z.array(meal),
  totals: amounts,
  remaining: amounts.nullable(),
});
const entry = z.object({ id: z.string(), revision: z.number() });
const weight = entry.extend({ kg: z.number(), display: z.string() });
const day = z.object({
  date: z.string(),
  timezone: z.string(),
  units: z.string(),
  targets: amounts.nullable(),
  plan: z.object({ type: z.string() }).nullable(),
  food,
  weight: weight.nullable(),
  runs: z.array(
    entry.extend({
      minutes: z.number(),
      distanceKm: z.number(),
      notes: z.string(),
    }),
  ),
});
const added = z.object({
  date: z.string(),
  added: z.array(meal),
  food: food.omit({ meals: true }),
});
const updated = z.object({ updated: meal, food });
const deleted = z.object({
  deleted: z.array(
    z.object({ id: z.string(), kind: z.string(), date: z.string() }),
  ),
});
const savedList = z.object({ savedMeals: z.array(meal) });
const savedAdded = savedList.extend({
  added: z.array(meal),
  alreadySaved: z.array(meal),
});
const logged = z.object({ replacedKg: z.number().nullable(), weight });
const run = z.object({ run: entry });
const history = z.object({
  days: z.array(z.object({ date: z.string(), calories: z.number() })),
});
const toolResult = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  structuredContent: z.unknown().optional(),
});

const full: AgentAccess = {
  read: true,
  write: true,
  targets: true,
  plan: false,
};
async function connect(
  owner: string,
  access: AgentAccess & Partial<AgentConnection> = full,
  connectionId = "test:owner",
) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([
    createFitnessMcpServer(owner, { connectionId, ...access }).connect(
      serverSide,
    ),
    client.connect(clientSide),
  ]);
  async function invoke(name: string, args: Record<string, unknown>) {
    return toolResult.parse(await client.callTool({ name, arguments: args }));
  }
  return {
    instructions: () => client.getInstructions() ?? "",
    async tools() {
      return (await client.listTools()).tools.map((tool) => tool.name).sort();
    },
    /** Calls a tool and validates its structured result. */
    async call<T>(
      name: string,
      args: Record<string, unknown>,
      schema: z.ZodType<T>,
    ): Promise<T> {
      const result = await invoke(name, args);
      if (result.isError)
        throw new Error(result.content.find((c) => c.type === "text")?.text);
      return schema.parse(result.structuredContent);
    },
    /** Calls a tool that should fail and returns its message. */
    async failure(name: string, args: Record<string, unknown>) {
      const result = await invoke(name, args);
      expect(result.isError).toBeTrue();
      return result.content.find((c) => c.type === "text")?.text ?? "";
    },
  };
}
const key = () => crypto.randomUUID();
const anything = z.record(z.string(), z.unknown());

test.skipIf(!configured)(
  "agents choose the nutrients the account tracks and log them",
  async () => {
    const { call, failure } = await connect(ownerC);
    // Fitness stores nutrients only while every served build reads them.
    setMinimumAppContractForTests(1);
    try {
      expect(
        await failure("fitness_update_food_targets", {
          requestId: key(),
          nutrients: { carbs: { track: true, target: 250 } },
        }),
      ).toContain("can't read yet");
    } finally {
      setMinimumAppContractForTests();
    }
    {
      const targets = await call(
        "fitness_update_food_targets",
        {
          requestId: key(),
          protein: 150,
          nutrients: {
            carbs: { track: true, target: 250 },
            fibre: { track: true },
          },
        },
        anything,
      );
      expect(targets).toEqual({
        targets: { calories: 2400, protein: 150, carbs: 250, fibre: null },
        trackedNutrients: ["carbs", "fibre"],
      });
      expect(
        await failure("fitness_update_food_targets", {
          requestId: key(),
          nutrients: { fibre: { track: false, target: 20 } },
        }),
      ).toContain("leave out the target");
      expect(
        await failure("fitness_update_food_targets", {
          requestId: key(),
          nutrients: { fat: { track: true, target: 2 } },
        }),
      ).toContain("fat");

      const logged = await call(
        "fitness_add_meals",
        {
          requestId: key(),
          verbose: true,
          meals: [
            {
              name: "Oats",
              calories: 400,
              protein: 20,
              carbs: 60,
              fibre: 8,
              fat: 9,
            },
            { name: "Coffee", calories: 10, protein: 0 },
          ],
        },
        anything,
      );
      const food = z
        .object({
          meals: z.array(anything),
          totals: anything,
          recordedIn: anything,
          remaining: anything,
        })
        .parse(logged.food);
      expect(food.totals).toEqual({
        calories: 410,
        protein: 20,
        carbs: 60,
        fibre: 8,
      });
      expect(food.recordedIn).toEqual({ carbs: 1, fibre: 1 });
      expect(food.remaining).toEqual({
        calories: 1990,
        protein: 130,
        carbs: 190,
        fibre: null,
      });
      const oats = z
        .object({ id: z.string(), revision: z.number() })
        .and(anything)
        .parse(food.meals.find((meal) => meal.name === "Oats"));
      // Values for nutrients the account doesn't track stay on the meal.
      expect(oats).toMatchObject({ carbs: 60, fibre: 8, fat: 9 });

      const edited = await call(
        "fitness_update_meal",
        {
          requestId: key(),
          id: oats.id,
          revision: oats.revision,
          fibre: null,
          carbs: 55,
        },
        anything,
      );
      expect(edited.updated).toEqual({
        id: oats.id,
        revision: 2,
        name: "Oats",
        calories: 400,
        protein: 20,
        carbs: 55,
        fat: 9,
      });

      const days = await call(
        "fitness_get_history",
        { from: today },
        z.object({ days: z.array(anything) }),
      );
      expect(days.days[0]).toMatchObject({
        calories: 410,
        carbs: 55,
        fibre: 0,
        meals: 2,
      });

      const saved = await call(
        "fitness_add_saved_meals",
        {
          requestId: key(),
          savedMeals: [
            { name: "Oats", calories: 400, protein: 20, carbs: 60 },
            { name: "Oats", calories: 400, protein: 20, carbs: 70 },
            { name: "oats", calories: 400, protein: 20, carbs: 60 },
          ],
        },
        z.object({ added: z.array(anything), alreadySaved: z.array(anything) }),
      );
      expect(saved.added).toHaveLength(2);
      expect(saved.alreadySaved).toHaveLength(1);
      const first = z
        .object({ id: z.string(), revision: z.number() })
        .parse(saved.added[0]);
      const savedEdit = await call(
        "fitness_update_saved_meal",
        {
          requestId: key(),
          id: first.id,
          revision: first.revision,
          carbs: null,
          fat: 7,
        },
        anything,
      );
      expect(savedEdit.updated).toEqual({
        id: first.id,
        revision: 2,
        name: "Oats",
        calories: 400,
        protein: 20,
        fat: 7,
      });

      const kept = await call(
        "fitness_update_food_targets",
        {
          requestId: key(),
          nutrients: { carbs: { track: true }, fibre: { track: false } },
        },
        anything,
      );
      expect(kept).toEqual({
        targets: { calories: 2400, protein: 150, carbs: 250 },
        trackedNutrients: ["carbs"],
      });
      const day = await call("fitness_get_day", {}, anything);
      expect(day).toMatchObject({
        trackedNutrients: ["carbs"],
        food: { totals: { calories: 410, protein: 20, carbs: 55 } },
      });

      const writer = await connect(ownerC, {
        read: false,
        write: false,
        targets: true,
        plan: false,
      });
      const receipt = await writer.call(
        "fitness_update_food_targets",
        { requestId: key(), nutrients: { fat: { track: true, target: 70 } } },
        anything,
      );
      expect(receipt).toEqual({ saved: true });
      // The receipt is the same whether or not the targets changed.
      const unchanged = await writer.call(
        "fitness_update_food_targets",
        { requestId: key(), nutrients: { fat: { track: true, target: 70 } } },
        anything,
      );
      expect(unchanged).toEqual(receipt);
      // A retry with the same request ID returns the first result without saving again.
      const retryId = key();
      const original = await call(
        "fitness_update_food_targets",
        { requestId: retryId, calories: 2500 },
        anything,
      );
      const before = (await loadRecords(ownerC)).find(
        (r) => r.id === settingsId,
      );
      const retried = await call(
        "fitness_update_food_targets",
        { requestId: retryId, calories: 2500 },
        anything,
      );
      expect(retried).toEqual(original);
      const after = (await loadRecords(ownerC)).find(
        (r) => r.id === settingsId,
      );
      expect(after?.revision).toBe(before?.revision);
      expect(
        await failure("fitness_update_food_targets", {
          requestId: retryId,
          calories: 2600,
        }),
      ).toContain("already used");
    }
  },
);

test.skipIf(!configured)(
  "agents log, edit and remove food for their own account",
  async () => {
    const { call, failure } = await connect(ownerA);
    const empty = await call("fitness_get_day", {}, day);
    expect(empty).toMatchObject({
      date: today,
      timezone,
      units: "lb",
      targets: { calories: 2400, protein: 120 },
      food: { meals: [], totals: { calories: 0, protein: 0 } },
    });
    expect(empty.plan?.type).toBeDefined();

    const meals = await call(
      "fitness_add_meals",
      {
        requestId: key(),
        meals: [
          { name: "Porridge with berries", calories: 420, protein: 14 },
          { name: "Chicken wrap", calories: 610, protein: 42.5 },
        ],
      },
      added,
    );
    expect(meals.added).toHaveLength(2);
    expect(meals.food.totals).toEqual({ calories: 1030, protein: 56.5 });
    expect(meals.food.remaining).toEqual({ calories: 1370, protein: 63.5 });

    const wrap = meals.added[1];
    if (!wrap) throw new Error("The wrap was not added.");
    const edit = await call(
      "fitness_update_meal",
      { requestId: key(), id: wrap.id, revision: wrap.revision, calories: 650 },
      updated,
    );
    expect(edit.updated).toEqual({
      id: wrap.id,
      revision: 2,
      name: "Chicken wrap",
      calories: 650,
      protein: 42.5,
    });
    expect(edit.food.totals.calories).toBe(1070);
    expect(
      await failure("fitness_update_meal", {
        requestId: key(),
        id: wrap.id,
        revision: wrap.revision,
        calories: 1,
      }),
    ).toContain("changed after you read it");

    const yesterday = addDays(today, -1);
    const moved = await call(
      "fitness_update_meal",
      { requestId: key(), id: wrap.id, revision: 2, date: yesterday },
      updated,
    );
    expect(moved.food.meals.map((m) => m.id)).toEqual([wrap.id]);
    const days = await call(
      "fitness_get_history",
      { from: yesterday },
      history,
    );
    expect(days.days.map((d) => d.calories)).toEqual([650, 420]);

    const removed = await call(
      "fitness_delete_entries",
      { requestId: key(), entries: [{ id: wrap.id, revision: 3 }] },
      deleted,
    );
    expect(removed.deleted).toEqual([
      { id: wrap.id, kind: "meal", date: yesterday },
    ]);
    const after = await call("fitness_get_day", { date: yesterday }, day);
    expect(after.food.meals).toEqual([]);

    expect(
      await failure("fitness_add_meals", {
        requestId: key(),
        meals: [{ name: "Too much", calories: 20000, protein: 1 }],
      }),
    ).toContain("calories");
  },
);

test.skipIf(!configured)(
  "a retried request saves once and a reused request ID fails",
  async () => {
    const { call, failure } = await connect(ownerA);
    const date = addDays(today, -3);
    const request = {
      requestId: key(),
      date,
      meals: [{ name: "Banana", calories: 105, protein: 1.3 }],
    };
    const first = await call("fitness_add_meals", request, added);
    const retry = await call("fitness_add_meals", request, added);
    expect(retry).toEqual(first);
    const stored = (await loadRecords(ownerA)).filter(
      (r) => r.data.kind === "meal" && r.data.date === date,
    );
    expect(stored).toHaveLength(1);
    expect(
      await failure("fitness_add_meals", {
        ...request,
        meals: [{ name: "Apple", calories: 95, protein: 0.5 }],
      }),
    ).toContain("already used");

    const banana = first.added[0];
    if (!banana) throw new Error("The banana was not added.");
    const removal = {
      requestId: key(),
      entries: [{ id: banana.id, revision: banana.revision }],
    };
    const removed = await call("fitness_delete_entries", removal, deleted);
    expect(await call("fitness_delete_entries", removal, deleted)).toEqual(
      removed,
    );
  },
);

test.skipIf(!configured)(
  "weigh-ins replace the day's value and runs follow the date rules",
  async () => {
    const { call, failure } = await connect(ownerA);
    const first = await call(
      "fitness_log_weight",
      { requestId: key(), weight: 176.4 },
      logged,
    );
    expect(first).toMatchObject({
      replacedKg: null,
      weight: { display: "176.4 lb" },
    });
    expect(first.weight.kg).toBeCloseTo(80.01, 2);
    const second = await call(
      "fitness_log_weight",
      { requestId: key(), weight: 79.5, unit: "kg" },
      logged,
    );
    expect(second).toMatchObject({ replacedKg: 80.01, weight: { kg: 79.5 } });
    const heavy = await call(
      "fitness_log_weight",
      { requestId: key(), date: addDays(today, -1), weight: 1101, unit: "lb" },
      logged,
    );
    expect(heavy.weight.display).toBe("1101 lb");
    const weights = (await loadRecords(ownerA)).filter(
      (r) => r.data.kind === "weight",
    );
    expect(weights).toHaveLength(2);

    const logRun = await call(
      "fitness_log_run",
      { requestId: key(), minutes: 31, distanceKm: 5.2 },
      run,
    );
    expect(
      await failure("fitness_log_run", {
        requestId: key(),
        date: addDays(today, 2),
        minutes: 30,
        distanceKm: 5,
      }),
    ).toContain("today or an earlier date");
    const current = await call("fitness_get_day", {}, day);
    expect(current.runs).toEqual([
      {
        id: logRun.run.id,
        revision: 1,
        minutes: 31,
        distanceKm: 5.2,
        notes: "",
      },
    ]);
    expect(current.weight?.kg).toBe(79.5);
  },
);

test.skipIf(!configured)(
  "agents only reach the authenticated account",
  async () => {
    const own = await connect(ownerA);
    const apple = (
      await own.call(
        "fitness_add_meals",
        {
          requestId: key(),
          meals: [{ name: "Apple", calories: 95, protein: 0.5 }],
        },
        added,
      )
    ).added[0];
    if (!apple) throw new Error("The apple was not added.");
    const other = await connect(ownerB);
    const otherDay = await other.call("fitness_get_day", {}, day);
    expect(otherDay.food.meals).toEqual([]);
    expect(otherDay.targets).toBeNull();
    expect(
      await other.failure("fitness_update_meal", {
        requestId: key(),
        id: apple.id,
        revision: apple.revision,
        calories: 1,
      }),
    ).toContain("No meal entry has the ID");
    expect(
      await other.failure("fitness_delete_entries", {
        requestId: key(),
        entries: [{ id: apple.id, revision: apple.revision }],
      }),
    ).toContain("No meal, saved meal, run, weigh-in entry");
    expect((await loadRecords(ownerA)).some((r) => r.id === apple.id)).toBe(
      true,
    );
  },
);

test.skipIf(!configured)(
  "a conflicting change rolls back the request and its receipt",
  async () => {
    const toast = await saveRecord(ownerB, {
      operationId: crypto.randomUUID(),
      id: crypto.randomUUID(),
      revision: 0,
      data: {
        kind: "meal",
        date: today,
        name: "Toast",
        calories: 200,
        protein: 6,
      },
    });
    if (toast.status !== "saved" || !toast.record) throw new Error("setup");
    const toastId = toast.record.id;
    const before = await loadRecords(ownerB);
    const receipt = { id: crypto.randomUUID(), fingerprint: "conflict" };
    const attempt = changeOnce(ownerB, receipt, async (change) => {
      await change.save({
        operationId: crypto.randomUUID(),
        id: crypto.randomUUID(),
        revision: 0,
        data: {
          kind: "meal",
          date: today,
          name: "Eggs",
          calories: 150,
          protein: 12,
        },
      });
      await change.save({
        operationId: crypto.randomUUID(),
        id: toastId,
        revision: 0,
        data: null,
      });
      return {};
    });
    expect(attempt).rejects.toBeInstanceOf(BatchConflict);
    await attempt.catch(() => undefined);
    expect(await loadRecords(ownerB)).toEqual(before);
    const [stored] =
      await database()`SELECT id FROM fitness_operations WHERE owner_id=${ownerB} AND id=${receipt.id}`;
    expect(stored).toBeUndefined();
  },
);

test("token scopes grant read and write access separately", () => {
  const none = { read: false, write: false, targets: false, plan: false };
  expect(agentAccess("oauth_token", ["profile", "email"])).toEqual(none);
  expect(agentAccess("oauth_token", ["fitness:read"])).toEqual({
    ...none,
    read: true,
  });
  // Food targets need their own consent; earlier write grants don't cover them.
  expect(agentAccess("oauth_token", ["fitness:read", "fitness:write"])).toEqual(
    { ...full, targets: false, plan: false },
  );
  expect(agentAccess("oauth_token", ["fitness:targets"])).toEqual({
    ...none,
    targets: true,
    plan: false,
  });
  expect(
    agentAccess("oauth_token", [
      "fitness:read",
      "fitness:write",
      "fitness:targets",
    ]),
  ).toEqual(full);
  expect(agentAccess("oauth_token", [])).toEqual({
    read: false,
    write: false,
    targets: false,
    plan: false,
  });
  expect(agentAccess("api_key", [])).toEqual({ ...full, plan: true });
  expect(agentAccess("oauth_token", ["fitness:plan"])).toEqual({
    ...none,
    plan: true,
  });
  expect(agentAccess("api_key", ["fitness:read"])).toEqual({
    ...none,
    read: true,
  });
  expect(agentAccess("api_key", ["other"])).toEqual(none);
});

test("assistants are told to request fitness:targets once Clerk issues it", () => {
  const before = process.env.FITNESS_TARGETS_SCOPE;
  try {
    delete process.env.FITNESS_TARGETS_SCOPE;
    expect(advertisedScopes()).toEqual(["fitness:read", "fitness:write"]);
    process.env.FITNESS_TARGETS_SCOPE = "enabled";
    expect(advertisedScopes()).toEqual([
      "fitness:read",
      "fitness:write",
      "fitness:targets",
    ]);
  } finally {
    if (before === undefined) delete process.env.FITNESS_TARGETS_SCOPE;
    else process.env.FITNESS_TARGETS_SCOPE = before;
  }
});

test("instructions mention only the tools and results a grant includes", () => {
  const tools = /fitness_[a-z_]+/g;
  const reader = instructions({
    read: true,
    write: false,
    targets: false,
    plan: false,
  });
  expect(reader.match(tools) ?? []).toEqual([]);
  expect(reader).toContain("need write access");
  const writer = instructions({
    read: false,
    write: true,
    targets: false,
    plan: false,
  });
  expect(writer.match(tools)).toEqual([
    "fitness_add_meals",
    "fitness_add_saved_meals",
  ]);
  expect(instructions({ ...full, targets: false, plan: false })).not.toContain(
    "fitness_update_food_targets",
  );
  const targetsOnly = instructions({
    read: false,
    write: false,
    targets: true,
    plan: false,
  });
  expect(targetsOnly.match(tools)).toEqual(["fitness_update_food_targets"]);
  expect(targetsOnly).toContain("requestId");
  expect(writer).not.toContain("totals");
  expect(writer).toContain("receipts");
  const both = instructions(full);
  expect(both).toContain("fitness_get_day");
  expect(both).toContain("fitness_search_meals");
  expect(both).toContain("totals");
});

test.skipIf(!configured)(
  "a connection lists only the tools its grant allows",
  async () => {
    const reader = await connect(ownerB, {
      read: true,
      write: false,
      targets: false,
      plan: false,
    });
    expect(await reader.tools()).toEqual([
      "fitness_get_day",
      "fitness_get_history",
      "fitness_get_protein_summary",
      "fitness_get_trends",
      "fitness_get_weekly_training",
      "fitness_help",
      "fitness_list_saved_meals",
      "fitness_list_schedule",
      "fitness_search_meals",
      "fitness_search_workouts",
    ]);
    expect(
      await reader.failure("fitness_add_meals", {
        requestId: key(),
        meals: [{ name: "Apple", calories: 95, protein: 0.5 }],
      }),
    ).toContain("not found");
    expect(reader.instructions()).toBe(
      instructions({ read: true, write: false, targets: false, plan: false }),
    );
    const writer = await connect(ownerB, {
      read: false,
      write: true,
      targets: false,
      plan: false,
    });
    expect(writer.instructions()).toBe(
      instructions({ read: false, write: true, targets: false, plan: false }),
    );
    expect(await writer.tools()).toEqual([
      "fitness_add_meals",
      "fitness_add_saved_meals",
      "fitness_delete_entries",
      "fitness_help",
      "fitness_log_run",
      "fitness_log_weight",
      "fitness_undo_last_addition",
      "fitness_update_meal",
      "fitness_update_saved_meal",
    ]);
    // A connection granted fitness:read and fitness:write before food
    // targets existed can't change them.
    const legacy = await connect(ownerB, {
      ...full,
      targets: false,
      plan: false,
    });
    expect(await legacy.tools()).not.toContain("fitness_update_food_targets");
    expect(
      await legacy.failure("fitness_update_food_targets", {
        requestId: key(),
        calories: 2000,
      }),
    ).toContain("not found");
    const targets = await connect(ownerB, {
      read: false,
      write: false,
      targets: true,
      plan: false,
    });
    expect(await targets.tools()).toEqual([
      "fitness_help",
      "fitness_update_food_targets",
    ]);
  },
);

test.skipIf(!configured)(
  "history accepts ranges at the end of the calendar",
  async () => {
    const { call, failure } = await connect(ownerB);
    const last = await call(
      "fitness_get_history",
      { from: "9999-12-31", to: "9999-12-31" },
      history,
    );
    expect(last.days.map((d) => d.date)).toEqual(["9999-12-31"]);
    const span = await call(
      "fitness_get_history",
      { from: "9999-10-31", to: "9999-12-31" },
      history,
    );
    expect(span.days).toHaveLength(62);
    expect(span.days.at(-1)?.date).toBe("9999-12-31");
    expect(
      await failure("fitness_get_history", {
        from: "9999-10-30",
        to: "9999-12-31",
      }),
    ).toContain("up to 62 days");
  },
);

test.skipIf(!configured)(
  "write-only connections receive their own receipts and change their own entries",
  async () => {
    const owner = await connect(ownerB);
    const date = addDays(today, -5);
    const dinner = (
      await owner.call(
        "fitness_add_meals",
        {
          requestId: key(),
          date,
          meals: [{ name: "Private dinner", calories: 800, protein: 40 }],
        },
        added,
      )
    ).added[0];
    if (!dinner) throw new Error("Expected a recorded meal.");
    await owner.call(
      "fitness_log_weight",
      { requestId: key(), date, weight: 70, unit: "kg" },
      logged,
    );
    const writer = await connect(
      ownerB,
      {
        read: false,
        write: true,
        targets: false,
        plan: false,
      },
      "test:writer",
    );
    const request = {
      requestId: key(),
      date,
      meals: [{ name: "Snack", calories: 150, protein: 5 }],
    };
    const receipts = [
      await writer.call("fitness_add_meals", request, z.unknown()),
      await writer.call("fitness_add_meals", request, z.unknown()),
    ];
    for (const receipt of receipts) {
      expect(JSON.stringify(receipt)).not.toContain("Private dinner");
      expect(receipt).toEqual({
        date,
        added: [expect.objectContaining({ name: "Snack", calories: 150 })],
      });
    }
    const snack = z.object({ added: z.array(entry) }).parse(receipts[0])
      .added[0];
    if (!snack) throw new Error("The snack was not added.");
    const edit = await writer.call(
      "fitness_update_meal",
      { requestId: key(), ...snack, protein: 6 },
      z.unknown(),
    );
    expect(edit).toEqual({ updated: { id: snack.id, revision: 2 } });
    expect(
      await writer.failure("fitness_update_meal", {
        requestId: key(),
        id: dinner.id,
        revision: dinner.revision,
        calories: 500,
      }),
    ).toBe(
      await writer.failure("fitness_update_meal", {
        requestId: key(),
        id: key(),
        revision: dinner.revision,
        calories: 500,
      }),
    );
    expect(
      await writer.failure("fitness_delete_entries", {
        requestId: key(),
        entries: [{ id: dinner.id, revision: dinner.revision }],
      }),
    ).toContain("Nothing was removed");
    const submission = { requestId: key(), date, weight: 71, unit: "kg" };
    const occupied = await writer.call(
      "fitness_log_weight",
      submission,
      z.unknown(),
    );
    expect(
      await writer.call("fitness_log_weight", submission, z.unknown()),
    ).toEqual(occupied);
    expect(
      (await owner.call("fitness_get_day", { date }, day)).weight?.kg,
    ).toBe(70);
    const ownDate = addDays(date, -1);
    const weigh = await writer.call(
      "fitness_log_weight",
      { requestId: key(), date: ownDate, weight: 71, unit: "kg" },
      z.unknown(),
    );
    const submitted = { status: "submitted", weight: { kg: 71 } };
    expect(occupied).toEqual({ date, ...submitted });
    expect(weigh).toEqual({ date: ownDate, ...submitted });
    expect(
      (await owner.call("fitness_get_day", { date: ownDate }, day)).weight?.kg,
    ).toBe(71);
    await writer.call(
      "fitness_log_weight",
      { ...submission, requestId: key(), date: ownDate, weight: 72 },
      z.unknown(),
    );
    expect(
      (await owner.call("fitness_get_day", { date: ownDate }, day)).weight?.kg,
    ).toBe(72);
    const removal = await writer.call(
      "fitness_delete_entries",
      { requestId: key(), entries: [{ id: snack.id, revision: 2 }] },
      z.unknown(),
    );
    expect(removal).toEqual({ deleted: [{ id: snack.id }] });

    // Each connection can use the same request ID for its own write.
    const shared = {
      requestId: key(),
      date,
      verbose: true,
      meals: [{ name: "Tea", calories: 5, protein: 0 }],
    };
    const full = await owner.call(
      "fitness_add_meals",
      shared,
      added.extend({ food }),
    );
    expect(full.food.meals.map((m) => m.name)).toContain("Private dinner");
    const writerResult = await writer.call(
      "fitness_add_meals",
      shared,
      z.object({ date: z.string(), added: z.array(meal) }),
    );
    expect(JSON.stringify(writerResult)).not.toContain("Private dinner");
    expect(writerResult.added[0]?.id).not.toBe(full.added[0]?.id);
    expect(await writer.call("fitness_add_meals", shared, z.unknown())).toEqual(
      writerResult,
    );
  },
);

test.skipIf(!configured)(
  "write-only connections lose an entry once someone else changes it",
  async () => {
    const writer = await connect(
      ownerB,
      { read: false, write: true, targets: false, plan: false },
      "test:corrected-writer",
    );
    const date = addDays(today, -12);
    await writer.call(
      "fitness_log_weight",
      { requestId: key(), date, weight: 80, unit: "kg" },
      z.unknown(),
    );
    const snack = z.object({ added: z.array(entry) }).parse(
      await writer.call(
        "fitness_add_meals",
        {
          requestId: key(),
          date,
          meals: [{ name: "Corrected snack", calories: 300, protein: 10 }],
        },
        z.unknown(),
      ),
    ).added[0];
    if (!snack) throw new Error("The snack was not added.");
    // The writer keeps the entries it changed last.
    expect(
      await writer.call(
        "fitness_update_meal",
        { requestId: key(), ...snack, calories: 320 },
        z.unknown(),
      ),
    ).toEqual({ updated: { id: snack.id, revision: 2 } });
    // The person corrects both entries in Fitness.
    const records = await loadRecords(ownerB);
    for (const record of records) {
      if (record.data.kind === "weight" && record.data.date === date)
        await saveRecord(ownerB, {
          operationId: key(),
          id: record.id,
          revision: record.revision,
          data: { ...record.data, kg: 78.4 },
        });
      if (record.id === snack.id && record.data.kind === "meal")
        await saveRecord(ownerB, {
          operationId: key(),
          id: record.id,
          revision: record.revision,
          data: { ...record.data, calories: 450 },
        });
    }
    await writer.call(
      "fitness_log_weight",
      { requestId: key(), date, weight: 81, unit: "kg" },
      z.unknown(),
    );
    const message = await writer.failure("fitness_update_meal", {
      requestId: key(),
      id: snack.id,
      revision: 3,
      calories: 120,
    });
    expect(message).toContain("this connection's latest receipts");
    expect(
      await writer.failure("fitness_delete_entries", {
        requestId: key(),
        entries: [{ id: snack.id, revision: 3 }],
      }),
    ).toContain("Nothing was removed");
    const after = await loadRecords(ownerB);
    const weight = after.find(
      (r) => r.data.kind === "weight" && r.data.date === date,
    );
    expect(weight?.data.kind === "weight" && weight.data.kg).toBe(78.4);
    const meal = after.find((r) => r.id === snack.id);
    expect(meal?.data.kind === "meal" && meal.data.calories).toBe(450);
  },
);

test.skipIf(!configured)(
  "write-only connections lose entries an older deployment let someone else change",
  async () => {
    const connectionId = "test:upgraded-writer";
    const writer = await connect(
      ownerB,
      { read: false, write: true, targets: false, plan: false },
      connectionId,
    );
    const sql = database();
    for (const [offset, mark] of [
      // An older deployment marked entries without a revision.
      [-20, connectionId],
      // An older deployment kept a newer mark when the person corrected it.
      [-21, null],
    ] as const) {
      const date = addDays(today, offset);
      await writer.call(
        "fitness_log_weight",
        { requestId: key(), date, weight: 80, unit: "kg" },
        z.unknown(),
      );
      const record = (await loadRecords(ownerB)).find(
        (r) => r.data.kind === "weight" && r.data.date === date,
      );
      if (!record) throw new Error("The weigh-in was not logged.");
      await sql`UPDATE fitness_records
        SET revision=revision + 1, data=${sql.json({ ...record.data, kg: 78.4 })},
          mcp_connection=COALESCE(${mark}::text, mcp_connection)
        WHERE owner_id=${ownerB} AND id=${record.id}`;
      await writer.call(
        "fitness_log_weight",
        { requestId: key(), date, weight: 81, unit: "kg" },
        z.unknown(),
      );
      const after = (await loadRecords(ownerB)).find((r) => r.id === record.id);
      expect(after?.data.kind === "weight" && after.data.kg).toBe(78.4);
    }
  },
);

test.skipIf(!configured)(
  "write tools refuse unknown fields and keep unchanged entries",
  async () => {
    const { call, failure } = await connect(ownerC);
    const date = addDays(today, -14);
    const lunch = (
      await call(
        "fitness_add_meals",
        {
          requestId: key(),
          date,
          meals: [{ name: "Unknown field lunch", calories: 500, protein: 30 }],
        },
        added,
      )
    ).added[0];
    if (!lunch) throw new Error("Expected a recorded meal.");
    expect(
      await failure("fitness_update_meal", {
        requestId: key(),
        id: lunch.id,
        revision: lunch.revision,
        fiber: 9,
      }),
    ).toContain("fiber");
    expect(
      await failure("fitness_add_saved_meals", {
        requestId: key(),
        savedMeals: [{ name: "Oats", calories: 300, protein: 10, fiber: 8 }],
      }),
    ).toContain("fiber");
    expect(
      await failure("fitness_update_food_targets", {
        requestId: key(),
        nutrients: { fibre: { track: true, goal: 30 } },
      }),
    ).toContain("goal");
    // A misspelled date would otherwise log the meal today.
    expect(
      await failure("fitness_add_meals", {
        requestId: key(),
        day: date,
        meals: [{ name: "Misdated lunch", calories: 400, protein: 20 }],
      }),
    ).toContain("day");
    expect(
      (await loadRecords(ownerC)).some(
        (r) => r.data.kind === "meal" && r.data.name === "Misdated lunch",
      ),
    ).toBe(false);
    expect(
      await failure("fitness_undo_last_addition", {
        requestId: key(),
        batch: "latest",
      }),
    ).toContain("batch");
    const unchanged = await call(
      "fitness_update_meal",
      { requestId: key(), id: lunch.id, revision: lunch.revision, protein: 30 },
      updated,
    );
    expect(unchanged.updated.revision).toBe(lunch.revision);
    const stored = (await loadRecords(ownerC)).find((r) => r.id === lunch.id);
    expect(stored?.revision).toBe(lunch.revision);
  },
);

function legacyReceipt(requestId: string, tool: string, input: object) {
  const digest = createHash("sha256")
    .update(`fitness-agent:${requestId}`)
    .digest("hex");
  return {
    id: `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`,
    fingerprint: createHash("sha256")
      .update(JSON.stringify({ tool, input }))
      .digest("hex"),
  };
}

test.skipIf(!configured)(
  "an older receipt prevents an exact retry from recording an entry twice",
  async () => {
    const requestId = key();
    const tool = "log_run";
    const input = { date: addDays(today, -6), minutes: 22, distanceKm: 3 };
    await changeOnce(
      ownerC,
      legacyReceipt(requestId, tool, input),
      async (change) => {
        const recorded = await change.save({
          operationId: key(),
          id: key(),
          revision: 0,
          data: { kind: "run", ...input, notes: "" },
        });
        return { full: { run: recorded }, receipt: { run: recorded } };
      },
    );
    const before = await loadRecords(ownerC);
    const { failure } = await connect(
      ownerC,
      { read: false, write: true, targets: false, plan: false },
      "test:legacy-retry",
    );
    expect(await failure("fitness_log_run", { requestId, ...input })).toBe(
      "An earlier version of Fitness saved this request. Check the entry in Fitness before sending it again.",
    );
    expect(await loadRecords(ownerC)).toEqual(before);
  },
);

test.skipIf(!configured)(
  "older saved-meal receipts prevent an exact retry after the grant changes",
  async () => {
    for (const legacyRead of [true, false]) {
      const requestId = key();
      const tool = legacyRead
        ? "add_saved_meals"
        : "add_saved_meals_write_only";
      const mealInput = { name: "Breakfast", calories: 420, protein: 32 };
      const input = { savedMeals: [mealInput] };
      await changeOnce(
        ownerC,
        legacyReceipt(requestId, tool, input),
        async (change) => {
          const recorded = await change.save({
            operationId: key(),
            id: key(),
            revision: 0,
            data: { kind: "regular", ...mealInput },
          });
          return {
            full: { added: [recorded] },
            receipt: { added: [recorded] },
          };
        },
      );
      const before = await loadRecords(ownerC);
      const { failure } = await connect(
        ownerC,
        { read: !legacyRead, write: true, targets: false, plan: false },
        "test:legacy-grant-change",
      );
      expect(
        await failure("fitness_add_saved_meals", { requestId, ...input }),
      ).toBe(
        "An earlier version of Fitness saved this request. Check the entry in Fitness before sending it again.",
      );
      expect(await loadRecords(ownerC)).toEqual(before);
    }
  },
);

test.skipIf(!configured)(
  "agents save, edit and remove saved meals",
  async () => {
    const owner = "integration:" + crypto.randomUUID();
    try {
      const { call, failure } = await connect(owner);
      const request = {
        requestId: key(),
        savedMeals: [
          { name: "Usual breakfast", calories: 420, protein: 32 },
          { name: "usual breakfast", calories: 420, protein: 32 },
          { name: "Protein shake", calories: 180, protein: 30 },
        ],
      };
      const first = await call("fitness_add_saved_meals", request, savedAdded);
      expect(first.added.map((m) => [m.name, m.revision])).toEqual([
        ["Usual breakfast", 1],
        ["Protein shake", 1],
      ]);
      expect(first.alreadySaved.map((m) => m.id)).toEqual([first.added[0]?.id]);
      expect(first.savedMeals).toHaveLength(2);
      expect(
        await call("fitness_add_saved_meals", request, savedAdded),
      ).toEqual(first);
      const again = await call(
        "fitness_add_saved_meals",
        {
          requestId: key(),
          savedMeals: [
            { name: "USUAL BREAKFAST", calories: 420, protein: 32 },
            { name: "Usual breakfast", calories: 450, protein: 32 },
          ],
        },
        savedAdded,
      );
      expect(again.alreadySaved.map((m) => m.name)).toEqual([
        "Usual breakfast",
      ]);
      expect(again.added.map((m) => m.calories)).toEqual([450]);
      const listed = await call("fitness_list_saved_meals", {}, savedList);
      expect(listed.savedMeals).toHaveLength(3);
      const shake = listed.savedMeals.find((m) => m.name === "Protein shake");
      if (!shake) throw new Error("The shake was not saved.");
      expect(
        await failure("fitness_add_saved_meals", {
          requestId: key(),
          savedMeals: [{ name: "Too much", calories: 20000, protein: 1 }],
        }),
      ).toContain("savedMeals");
      expect(
        await failure("fitness_update_saved_meal", {
          requestId: key(),
          id: shake.id,
          revision: shake.revision + 1,
          protein: 35,
        }),
      ).toContain("changed after you read it");
      const edit = await call(
        "fitness_update_saved_meal",
        {
          requestId: key(),
          id: shake.id,
          revision: shake.revision,
          protein: 35,
        },
        z.object({ updated: meal }),
      );
      expect(edit.updated).toEqual({ ...shake, revision: 2, protein: 35 });
      const logged = await call(
        "fitness_add_meals",
        {
          requestId: key(),
          meals: [{ name: "Protein shake", calories: 180, protein: 35 }],
        },
        added,
      );
      const loggedMeal = logged.added[0];
      if (!loggedMeal) throw new Error("The meal was not logged.");
      expect(
        await failure("fitness_update_saved_meal", {
          requestId: key(),
          ...loggedMeal,
          name: "Not saved",
        }),
      ).toContain("No saved meal entry");
      expect(
        await failure("fitness_update_meal", {
          requestId: key(),
          id: shake.id,
          revision: 2,
          name: "Not logged",
        }),
      ).toContain("No meal entry");
      const removal = await call(
        "fitness_delete_entries",
        { requestId: key(), entries: [{ id: shake.id, revision: 2 }] },
        z.object({
          deleted: z.array(
            z.object({ id: z.string(), kind: z.string(), date: z.null() }),
          ),
        }),
      );
      expect(removal.deleted).toEqual([
        { id: shake.id, kind: "savedMeal", date: null },
      ]);
      const remaining = await call("fitness_list_saved_meals", {}, savedList);
      expect(remaining.savedMeals.map((m) => m.name)).toEqual([
        "Usual breakfast",
        "Usual breakfast",
      ]);
      const day = await call("fitness_get_day", {}, z.object({ food }));
      expect(day.food.meals.map((m) => m.name)).toEqual(["Protein shake"]);

      // A write-only connection cannot tell which meals are already saved.
      const writer = await connect(owner, {
        read: false,
        write: true,
        targets: false,
        plan: false,
      });
      const receipt = await writer.call(
        "fitness_add_saved_meals",
        {
          requestId: key(),
          savedMeals: [
            { name: "Usual breakfast", calories: 420, protein: 32 },
            { name: "Late snack", calories: 200, protein: 10 },
            { name: "late snack", calories: 200, protein: 10 },
          ],
        },
        z.unknown(),
      );
      expect(receipt).toEqual({
        added: [
          expect.objectContaining({ name: "Usual breakfast", revision: 1 }),
          expect.objectContaining({ name: "Late snack", revision: 1 }),
        ],
      });
      const snack = z.object({ added: z.array(entry) }).parse(receipt).added[1];
      if (!snack) throw new Error("The snack was not saved.");
      expect(
        await writer.call(
          "fitness_update_saved_meal",
          { requestId: key(), ...snack, calories: 210 },
          z.unknown(),
        ),
      ).toEqual({ updated: { id: snack.id, revision: 2 } });
      // Without read access, a missing entry and a changed one fail alike.
      const missing = crypto.randomUUID();
      const errors = [
        await writer.failure("fitness_update_saved_meal", {
          requestId: key(),
          id: snack.id,
          revision: 1,
          calories: 1,
        }),
        await writer.failure("fitness_update_saved_meal", {
          requestId: key(),
          id: missing,
          revision: 1,
          calories: 1,
        }),
        await writer.failure("fitness_delete_entries", {
          requestId: key(),
          entries: [{ id: snack.id, revision: 1 }],
        }),
        await writer.failure("fitness_delete_entries", {
          requestId: key(),
          entries: [{ id: missing, revision: 1 }],
        }),
      ].map((message) => message.replace(missing, snack.id));
      expect(errors[0]).toBe(errors[1]);
      expect(errors[2]).toBe(errors[3]);
      expect(errors[0]).toContain("this connection's latest receipt");
      // A failed batch does not show which of its other entries matched.
      const batches = [
        await writer.failure("fitness_delete_entries", {
          requestId: key(),
          entries: [
            { id: snack.id, revision: 2 },
            { id: missing, revision: 1 },
          ],
        }),
        await writer.failure("fitness_delete_entries", {
          requestId: key(),
          entries: [
            { id: snack.id, revision: 1 },
            { id: missing, revision: 1 },
          ],
        }),
      ];
      expect(batches[0]).toBe(batches[1]);
      expect(batches[0]).not.toContain(snack.id);
      expect(batches[0]).toContain("Nothing was removed");
      const kept = await call("fitness_list_saved_meals", {}, savedList);
      expect(kept.savedMeals.find((m) => m.id === snack.id)?.revision).toBe(2);
      expect(
        await writer.failure("fitness_add_saved_meals", request),
      ).toContain("already used for a different change");
      const writerRequest = {
        requestId: key(),
        savedMeals: [{ name: "Oats", calories: 300, protein: 10 }],
      };
      await writer.call("fitness_add_saved_meals", writerRequest, z.unknown());
      expect(await failure("fitness_add_saved_meals", writerRequest)).toContain(
        "already used for a different change",
      );
      const reused = {
        requestId: key(),
        savedMeals: [{ name: "Tea", calories: 5, protein: 0 }],
      };
      await call("fitness_add_saved_meals", reused, savedAdded);
      expect(
        await failure("fitness_add_saved_meals", {
          ...reused,
          savedMeals: [{ name: "Coffee", calories: 5, protein: 0 }],
        }),
      ).toContain("already used for a different change");
    } finally {
      const sql = database();
      await sql`DELETE FROM fitness_operations WHERE owner_id=${owner}`;
      await sql`DELETE FROM fitness_records WHERE owner_id=${owner}`;
      await sql`DELETE FROM fitness_accounts WHERE owner_id=${owner}`;
    }
  },
);

test.skipIf(!configured)(
  "partial meal search, pagination and compact food reads",
  async () => {
    const { call, failure } = await connect(searchOwner);
    const yesterday = addDays(today, -1);
    const from = addDays(today, -2);
    await saveRecord(searchOwner, {
      operationId: key(),
      id: settingsId,
      revision: 0,
      data: defaultSettings(from, timezone),
    });
    await call(
      "fitness_add_meals",
      {
        requestId: key(),
        date: yesterday,
        meals: [{ name: "Roast chicken", calories: 240, protein: 119.49 }],
      },
      added,
    );
    await call(
      "fitness_add_meals",
      {
        requestId: key(),
        date: today,
        meals: [{ name: "Rice", calories: 300, protein: 5 }],
      },
      added,
    );

    const compactInput = {
      requestId: key(),
      date: today,
      response: "compact",
      meals: [{ name: "Grilled Chicken Bowl", calories: 600, protein: 114.8 }],
    };
    const compact = z.object({
      date: z.string(),
      added: z.array(meal),
      food: z.strictObject({
        totals: amounts,
        remaining: amounts,
        recordedIn: z.object({}),
      }),
    });
    const receipt = await call("fitness_add_meals", compactInput, compact);
    expect(receipt.food.totals).toEqual({ calories: 900, protein: 119.8 });
    expect(await call("fitness_add_meals", compactInput, compact)).toEqual(
      receipt,
    );

    const foodOnly = await call(
      "fitness_get_day",
      { date: today, sections: ["food"] },
      anything,
    );
    expect(Object.keys(foodOnly).sort()).toEqual([
      "date",
      "food",
      "targets",
      "timezone",
      "today",
      "trackedNutrients",
    ]);
    expect(z.object({ food }).parse(foodOnly).food.meals).toHaveLength(2);

    const matches = z.object({
      meals: z.array(meal.extend({ date: z.string() })),
      nextCursor: z.string().optional(),
    });
    const args = { query: "cHiCkEn", from, to: today, limit: 1 };
    const first = await call("fitness_search_meals", args, matches);
    expect(first.meals).toEqual(
      receipt.added.map((entry) => ({ date: today, ...entry })),
    );
    if (!first.nextCursor) throw new Error("Expected a second page.");
    const second = await call(
      "fitness_search_meals",
      { ...args, cursor: first.nextCursor },
      matches,
    );
    expect(second.meals.map(({ name }) => name)).toEqual(["Roast chicken"]);
    expect(second.nextCursor).toBeUndefined();
    expect(
      await failure("fitness_search_meals", {
        ...args,
        query: "rice",
        cursor: first.nextCursor,
      }),
    ).toContain("same search filters");
    expect(
      await failure("fitness_search_meals", {
        query: "chicken",
        cursor: "invalid",
      }),
    ).toContain("cursor");
    expect(
      await failure("fitness_search_meals", {
        query: "chicken",
        from: today,
        to: yesterday,
      }),
    ).toContain("start date");

    await call(
      "fitness_add_saved_meals",
      {
        requestId: key(),
        savedMeals: [
          { name: "Chicken wrap", calories: 400, protein: 30 },
          { name: "ΟΣΑ", calories: 100, protein: 5 },
          { name: "Yoghurt", calories: 130, protein: 15 },
        ],
      },
      savedAdded,
    );
    const saved = await call(
      "fitness_search_meals",
      { query: "chicken", source: "saved" },
      z.object({ meals: z.array(meal) }),
    );
    expect(saved.meals.map(({ name }) => name)).toEqual(["Chicken wrap"]);
    expect(
      (
        await call(
          "fitness_search_meals",
          { query: "ΟΣ", source: "saved" },
          z.object({ meals: z.array(meal) }),
        )
      ).meals.map(({ name }) => name),
    ).toEqual(["ΟΣΑ"]);
    expect(
      await failure("fitness_search_meals", {
        query: "chicken",
        source: "saved",
        from,
      }),
    ).toContain("logged meals");
    const other = await connect(ownerB);
    expect(
      (await other.call("fitness_search_meals", args, matches)).meals,
    ).toEqual([]);
    expect(
      await other.failure("fitness_search_meals", {
        ...args,
        cursor: first.nextCursor,
      }),
    ).toContain("same search filters");

    expect(
      await call("fitness_get_protein_summary", { from, to: today }, anything),
    ).toEqual({
      from,
      to: today,
      timezone,
      targetGrams: 120,
      daysWithMeals: 2,
      daysWithoutMeals: 1,
      daysAtTarget: 1,
    });
  },
);

test.skipIf(!configured)(
  "workout and catalogue filters recognise aliases and read corrected results",
  async () => {
    const { call } = await connect(searchOwner, { ...full, plan: true });
    const yesterday = addDays(today, -1);
    const correctedDate = addDays(yesterday, -1);
    const settings = defaultSettings(yesterday, timezone);
    const routine = settings.routines[0];
    if (!routine) throw new Error("Expected a strength routine.");
    const draft = createWorkout(settings, routine, yesterday, false, []);
    const workout = {
      ...draft,
      startedAt: `${correctedDate}T08:00:00Z`,
      finishedAt: `${correctedDate}T09:00:00.9009Z`,
      notes: "Note outside the search result",
      exercises: draft.exercises.map((exercise) => ({
        ...exercise,
        sets: exercise.sets.map((set) => ({ ...set, done: true, loadKg: 15 })),
      })),
    };
    const workoutId = "10000000-0000-4000-8000-000000000001";
    const earlier = [
      { id: key(), time: `09:00:00.9008${"1".repeat(530)}Z` },
      { id: "10000000-0000-4000-8000-000000000002", time: "09:00:00.9001Z" },
      { id: key(), time: "09:00:00Z" },
    ];
    for (const { id, time } of earlier)
      await saveRecord(searchOwner, {
        operationId: key(),
        id,
        revision: 0,
        data: {
          ...workout,
          date: correctedDate,
          finishedAt: `${correctedDate}T${time}`,
        },
      });
    await saveRecord(searchOwner, {
      operationId: key(),
      id: workoutId,
      revision: 0,
      data: workout,
    });
    await saveRecord(searchOwner, {
      operationId: key(),
      id: key(),
      revision: 0,
      data: {
        kind: "workoutCorrection",
        workoutId,
        reason: "Correct the date and recorded weight",
        replacement: {
          ...workout,
          date: correctedDate,
          exercises: workout.exercises.map((exercise) =>
            exercise.prescription.id === "bench"
              ? {
                  ...exercise,
                  sets: exercise.sets.map((set) => ({ ...set, loadKg: 20 })),
                }
              : exercise,
          ),
        },
      },
    });
    const result = z.object({
      nextCursor: z.string().optional(),
      workouts: z.array(
        z.strictObject({
          id: z.string(),
          date: z.string(),
          name: z.string(),
          exercises: z.array(
            z.object({
              id: z.string(),
              sets: z.array(z.object({ loadKg: z.number() })),
            }),
          ),
        }),
      ),
    });
    const args = {
      exercise: "Flat dumbbell press",
      includeSets: true,
      limit: 1,
    };
    let page = await call("fitness_search_workouts", args, result);
    expect(page.workouts).toEqual([
      {
        id: workoutId,
        date: correctedDate,
        name: workout.name,
        exercises: [
          {
            id: "bench",
            sets: [{ loadKg: 20 }, { loadKg: 20 }, { loadKg: 20 }],
          },
        ],
      },
    ]);
    for (const { id } of earlier) {
      if (!page.nextCursor) throw new Error("Expected another workout.");
      page = await call(
        "fitness_search_workouts",
        { ...args, cursor: page.nextCursor },
        result,
      );
      expect(page.workouts.map((workout) => workout.id)).toEqual([id]);
    }
    expect(page.nextCursor).toBeUndefined();
    expect(
      (
        await call(
          "fitness_search_workouts",
          { ...args, from: yesterday },
          result,
        )
      ).workouts,
    ).toEqual([]);

    const list = z.object({ exercises: z.array(z.object({ id: z.string() })) });
    const filter = {
      query: "Flat dumbbell press",
      muscle: "chest",
      equipment: "dumbbells",
    };
    expect(
      (
        await call(
          "fitness_list_exercises",
          { ...filter, availableEquipment: ["dumbbells", "adjustable-bench"] },
          list,
        )
      ).exercises,
    ).toEqual([{ id: "bench" }]);
    expect(
      await call(
        "fitness_list_exercises",
        {
          ...filter,
          availableEquipment: ["dumbbells"],
          includeOptions: false,
        },
        z.strictObject(list.shape),
      ),
    ).toEqual({ exercises: [] });
  },
);

test.skipIf(!configured)(
  "schedule reads apply overrides and additional sessions and scope their details",
  async () => {
    const date = mondayOf(today);
    const next = addDays(date, 1);
    const future = addDays(date, 7);
    const addedRunId = key();
    const completedRun = structuredRunSchema.parse({
      name: "Tempo",
      steps: [{ name: "Run", metric: "time", target: 600 }],
    });
    const addedRun = { ...completedRun, name: "Easy strides" };
    const settings = settingsSchema.parse({
      ...defaultSettings(date, timezone),
      dayPlans: {
        [date]: { type: "run", routine: null, run: completedRun },
        [next]: { type: "rest", routine: null },
      },
      extraSessions: {
        [date]: [{ id: addedRunId, type: "run", run: addedRun }],
        [future]: [{ id: addedRunId, type: "run", run: addedRun }],
      },
    });
    await storeContractForTests(7);
    try {
      await saveRecord(scheduleOwner, {
        operationId: key(),
        id: settingsId,
        revision: 0,
        data: settings,
      });
      const { call, failure } = await connect(scheduleOwner);
      await call(
        "fitness_log_run",
        { requestId: key(), date, distanceKm: 2, minutes: 10 },
        run,
      );
      const result = z.object({
        sessions: z.array(anything),
        nextCursor: z.string().optional(),
      });
      const args = { from: date, to: next, type: "run", limit: 1 };
      const first = await call("fitness_list_schedule", args, result);
      expect(first.sessions).toEqual([
        expect.objectContaining({ date, name: "Tempo", status: "done" }),
      ]);
      expect(first.sessions[0]).not.toHaveProperty("run");
      if (!first.nextCursor) throw new Error("Expected an additional session.");
      const second = await call(
        "fitness_list_schedule",
        { ...args, cursor: first.nextCursor },
        result,
      );
      expect(second.sessions).toEqual([
        expect.objectContaining({ date, id: addedRunId, name: "Easy strides" }),
      ]);
      expect(second.nextCursor).toBeUndefined();
      expect(
        await failure("fitness_list_schedule", {
          ...args,
          includeDetails: true,
        }),
      ).toContain("training plan access");
      const planner = await connect(scheduleOwner, { ...full, plan: true });
      const dayPlan = z.object({
        plan: z.object({ additionalSessions: z.array(anything) }),
      });
      expect(
        (await call("fitness_get_day", { date, sections: ["plan"] }, dayPlan))
          .plan.additionalSessions,
      ).toEqual([{ id: addedRunId, type: "run", name: "Easy strides" }]);
      const additional = [{ id: addedRunId, type: "run", run: addedRun }];
      expect(
        (
          await planner.call(
            "fitness_get_day",
            { date, sections: ["plan"] },
            dayPlan,
          )
        ).plan.additionalSessions,
      ).toEqual(additional);
      // The full day applies the same access as the plan section.
      expect(
        (await call("fitness_get_day", { date }, dayPlan)).plan
          .additionalSessions,
      ).toEqual([{ id: addedRunId, type: "run", name: "Easy strides" }]);
      expect(
        (await planner.call("fitness_get_day", { date }, dayPlan)).plan
          .additionalSessions,
      ).toEqual(additional);
      expect(
        (
          await planner.call(
            "fitness_list_schedule",
            { ...args, status: "done", includeDetails: true },
            result,
          )
        ).sessions,
      ).toEqual([
        expect.objectContaining({
          date,
          name: "Tempo",
          status: "done",
          run: completedRun,
        }),
      ]);
      const futureArgs = {
        from: future,
        to: future,
        includeDetails: true,
        limit: 1,
      };
      const futurePage = await planner.call(
        "fitness_list_schedule",
        futureArgs,
        result,
      );
      const routine = z.object({
        routine: z.object({
          exercises: z.array(z.object({ sets: z.number() })),
        }),
      });
      expect(
        routine.parse(futurePage.sessions[0]).routine.exercises[0]?.sets,
      ).toBe(2);
      if (!futurePage.nextCursor)
        throw new Error("Expected a second schedule page.");
      const edit = await saveRecord(scheduleOwner, {
        operationId: key(),
        id: settingsId,
        revision: 1,
        data: {
          ...settings,
          dayPlans: {
            ...settings.dayPlans,
            [future]: { type: "rest", routine: null },
          },
        },
      });
      expect(edit.status).toBe("saved");
      expect(
        await planner.failure("fitness_list_schedule", {
          ...futureArgs,
          cursor: futurePage.nextCursor,
        }),
      ).toContain("start again without a cursor");
      expect(
        (await planner.call("fitness_list_schedule", futureArgs, result))
          .sessions,
      ).toEqual([
        expect.objectContaining({ date: future, id: addedRunId, type: "run" }),
      ]);
      const writer = await connect(scheduleOwner, {
        read: false,
        write: true,
        plan: false,
        targets: false,
      });
      expect(
        await writer.failure("fitness_search_meals", { query: "chicken" }),
      ).toContain("not found");
      expect(await writer.failure("fitness_list_schedule", args)).toContain(
        "not found",
      );
    } finally {
      await storeContractForTests(4);
    }
  },
);

test.skipIf(!configured)(
  "saved meal references scale nutrition and roll back a rejected batch",
  async () => {
    const { call, failure } = await connect(searchOwner);
    const portionDate = addDays(today, -9);
    const saved = await call(
      "fitness_add_saved_meals",
      {
        requestId: key(),
        savedMeals: [
          { name: "Granola (90 g)", calories: 450, protein: 12, fibre: 6 },
        ],
      },
      savedAdded,
    );
    const template = saved.added[0];
    if (!template) throw new Error("Expected a saved serving.");
    const reference = { savedMealId: template.id, revision: template.revision };
    const input = {
      requestId: key(),
      date: portionDate,
      meals: [
        { ...reference, portion: { grams: 60, servingGrams: 90 } },
        { ...reference, quantity: 0.67 },
        { name: "Milk", calories: 75, protein: 5 },
      ],
    };
    const scaledReceipt = added.extend({
      added: z.array(meal.extend({ fibre: z.number().optional() })),
    });
    const result = await call("fitness_add_meals", input, scaledReceipt);
    expect(result.added).toMatchObject([
      { name: "Granola (90 g)", calories: 300, protein: 8, fibre: 4 },
      { name: "Granola (90 g)", calories: 301.5, protein: 8.04, fibre: 4.02 },
      { name: "Milk", calories: 75, protein: 5 },
    ]);
    expect(result.food.totals).toEqual({ calories: 676.5, protein: 21.04 });
    await call(
      "fitness_update_saved_meal",
      {
        requestId: key(),
        id: template.id,
        revision: template.revision,
        calories: 465,
      },
      anything,
    );
    expect(await call("fitness_add_meals", input, anything)).toMatchObject(
      result,
    );
    expect(
      (await call("fitness_add_meals", input, anything)).food,
    ).not.toHaveProperty("meals");

    const missing = await failure("fitness_add_meals", {
      ...input,
      requestId: key(),
      meals: [
        { name: "Toast", calories: 80, protein: 3 },
        { savedMealId: key() },
      ],
    });
    expect(missing).toContain("No saved meal");
    expect(
      await failure("fitness_add_meals", {
        ...input,
        requestId: key(),
        meals: [reference],
      }),
    ).toContain("saved meal changed");
    expect(
      (await call("fitness_get_day", { date: portionDate }, day)).food.meals,
    ).toHaveLength(3);
    const writer = await connect(searchOwner, { ...full, read: false });
    const writerInput = {
      requestId: key(),
      date: portionDate,
      meals: [reference],
    };
    expect(await writer.failure("fitness_add_meals", writerInput)).toEqual(
      await writer.failure("fitness_add_meals", {
        ...writerInput,
        meals: [{ ...reference, savedMealId: key() }],
      }),
    );
    expect(
      (await call("fitness_get_day", { date: portionDate }, day)).food.meals,
    ).toHaveLength(3);
  },
);

test.skipIf(!configured)(
  "agents can copy a meal and read a food summary and trends",
  async () => {
    const { call } = await connect(summariesOwner);
    const to = addDays(today, -19);
    await saveRecord(summariesOwner, {
      operationId: key(),
      id: settingsId,
      revision: 0,
      data: defaultSettings(addDays(to, -13), timezone),
    });
    const originalDate = addDays(to, -2);
    const initial = await call(
      "fitness_add_meals",
      {
        requestId: key(),
        date: originalDate,
        meals: [{ name: "Oats and berries", calories: 410, protein: 25 }],
      },
      added,
    );
    const original = initial.added[0];
    if (!original) throw new Error("Expected a logged meal.");
    for (const date of [addDays(to, -1), to]) {
      const result = await call(
        "fitness_add_meals",
        {
          requestId: key(),
          date,
          meals: [{ loggedMealId: original.id, revision: original.revision }],
        },
        anything,
      );
      expect(result).toMatchObject({
        date,
        added: [{ name: original.name, calories: 410, protein: 25 }],
      });
      if (date === to)
        expect(result.saveSuggestions).toEqual([
          expect.objectContaining({ loggedDays: 3 }),
        ]);
      else expect(result).not.toHaveProperty("saveSuggestions");
    }
    const summary = await call(
      "fitness_get_day",
      { date: to, view: "food-summary" },
      anything,
    );
    expect(summary).toMatchObject({
      date: to,
      food: {
        mealNames: ["Oats and berries"],
        totals: { calories: 410, protein: 25 },
      },
      nextStep: "95 g protein to go.",
    });
    expect(summary.food).not.toHaveProperty("meals");
    expect(await call("fitness_help", {}, anything)).toMatchObject({
      schemaVersion: "1.2.0",
    });
    const results = await call(
      "fitness_get_trends",
      { to, weeks: 2 },
      z.object({ weeks: z.array(anything) }),
    );
    expect(results.weeks).toEqual([
      expect.objectContaining({
        daysWithMeals: 0,
        averageCalories: null,
        weighIns: 0,
      }),
      expect.objectContaining({
        daysWithMeals: 3,
        averageCalories: 410,
        averageProteinGrams: 25,
      }),
    ]);
    const weekly = await call(
      "fitness_get_weekly_training",
      { date: to },
      z.object({ weeks: z.array(anything) }),
    );
    expect(weekly.weeks[0]).toMatchObject({
      monday: mondayOf(to),
      strength: { done: 0 },
      runs: { done: 0 },
    });

    await call(
      "fitness_add_saved_meals",
      {
        requestId: key(),
        savedMeals: [{ name: "Chicken lunch", calories: 500, protein: 30 }],
      },
      savedAdded,
    );
    const search = await call(
      "fitness_search_meals",
      {
        query: "my usual chickn lunch",
        source: "saved",
        match: "similar",
      },
      z.object({ meals: z.array(meal) }),
    );
    expect(search.meals.map(({ name }) => name)).toEqual(["Chicken lunch"]);
    for (const offset of [-3, -2, -1]) {
      await call(
        "fitness_add_meals",
        {
          requestId: key(),
          date: addDays(to, offset),
          meals: [{ name: "Dinner: beans", calories: 460, protein: 25 }],
        },
        added,
      );
    }
    expect(
      (
        await call(
          "fitness_get_day",
          { date: to, view: "food-summary" },
          anything,
        )
      ).nextStep,
    ).toBe(
      "95 g protein to go. Meals named dinner averaged 25 g protein across 3 recent days.",
    );
  },
);

test.skipIf(!configured)(
  "planned run receipts and weekly pace comparisons use the linked session",
  async () => {
    const date = mondayOf(addDays(today, -14));
    const target = { fast: 360, slow: 420 };
    const beforeStart = addDays(date, -7);
    const addedSession = key();
    const duplicateDay = addDays(date, 1);
    const fastBoundaryDay = addDays(date, 2);
    const slowBoundaryDay = addDays(date, 3);
    const fresh = await loadRecords(summariesOwner);
    const current = fresh.find(({ id }) => id === settingsId);
    const stored =
      current?.data.kind === "settings"
        ? current.data
        : defaultSettings(date, timezone);
    await storeContractForTests(7);
    try {
      const plan = {
        type: "run" as const,
        routine: null,
        run: {
          name: "Easy endurance",
          steps: [
            {
              name: "Easy",
              metric: "time" as const,
              target: 600,
              pace: target,
            },
          ],
        },
      };
      await saveRecord(summariesOwner, {
        operationId: key(),
        id: settingsId,
        revision: current?.revision ?? 0,
        data: {
          ...stored,
          startDate: date,
          extraSessions: {
            [beforeStart]: [{ id: addedSession, type: "run", run: plan.run }],
          },
          dayPlans: Object.fromEntries(
            [
              date,
              beforeStart,
              duplicateDay,
              fastBoundaryDay,
              slowBoundaryDay,
            ].map((day) => [day, plan]),
          ),
        },
      });
      const { call, failure } = await connect(summariesOwner, {
        ...full,
        plan: true,
      });
      const limited = await connect(summariesOwner, { ...full, plan: false });
      expect(
        await call(
          "fitness_list_schedule",
          { from: beforeStart, to: beforeStart },
          anything,
        ),
      ).toMatchObject({ sessions: [{ id: addedSession, status: "missed" }] });
      expect(await limited.tools()).not.toContain("fitness_review_runs");
      const input = {
        planSessionId: regularSessionId,
        date,
        minutes: 25,
        distanceKm: 5,
      };
      const request = { requestId: key(), ...input };
      const logged = await call("fitness_log_run", request, anything);
      const pace = { actualSecondsPerKm: 300, target, comparison: "too-fast" };
      expect(logged).toMatchObject({
        pace,
        run: { planSessionId: regularSessionId },
      });
      expect(
        await limited.call("fitness_log_run", request, anything),
      ).not.toHaveProperty("pace");

      const untagged = {
        requestId: key(),
        date: duplicateDay,
        minutes: 32,
        distanceKm: 5,
      };
      await call("fitness_log_run", untagged, anything);
      expect(
        await failure("fitness_log_run", {
          ...input,
          requestId: key(),
          date: duplicateDay,
        }),
      ).toContain("already has a result");
      expect(
        await failure("fitness_log_run", {
          ...input,
          requestId: key(),
          date: beforeStart,
        }),
      ).toContain("scheduled run");
      await call(
        "fitness_log_run",
        { ...untagged, requestId: key(), date: beforeStart },
        anything,
      );
      expect(
        await call("fitness_review_runs", { date: beforeStart }, anything),
      ).toMatchObject({
        runs: [],
        easyRunsTooFast: 0,
      });
      const datedRun = await call(
        "fitness_log_run",
        {
          ...input,
          requestId: key(),
          date: beforeStart,
          planSessionId: addedSession,
        },
        anything,
      );
      expect(datedRun.run).toMatchObject({ planSessionId: addedSession });
      expect(
        await call(
          "fitness_list_schedule",
          { from: beforeStart, to: beforeStart },
          anything,
        ),
      ).toMatchObject({ sessions: [{ id: addedSession, status: "done" }] });

      const lower = await call(
        "fitness_log_run",
        {
          ...input,
          requestId: key(),
          date: fastBoundaryDay,
          minutes: 6.06,
          distanceKm: 1.01,
        },
        anything,
      );
      expect(lower.pace).toEqual({
        actualSecondsPerKm: 360,
        target,
        comparison: "in-range",
      });

      const limitedRequest = {
        ...input,
        requestId: key(),
        date: slowBoundaryDay,
        minutes: 7.07,
        distanceKm: 1.01,
      };
      const limitedLog = await limited.call(
        "fitness_log_run",
        limitedRequest,
        anything,
      );
      expect(limitedLog).not.toHaveProperty("pace");
      expect(limitedLog.run).toMatchObject({ planSessionId: regularSessionId });
      const upper = await call(
        "fitness_review_runs",
        { date: slowBoundaryDay },
        z.object({ runs: z.array(anything) }),
      );
      expect(
        upper.runs.find((run) => run.date === slowBoundaryDay)?.pace,
      ).toEqual({ actualSecondsPerKm: 420, target, comparison: "in-range" });
      const review = await call(
        "fitness_review_runs",
        { date },
        z.object({ runs: z.array(anything), easyRunsTooFast: z.number() }),
      );
      expect(review.easyRunsTooFast).toBe(1);
      expect(review.runs.find((run) => run.date === date)).toMatchObject({
        name: "Easy endurance",
        pace,
      });
    } finally {
      await storeContractForTests(4);
    }
  },
);

/** The receipt ID a connection's request is stored under. */
function connectionReceipt(connectionId: string, requestId: string) {
  const digest = createHash("sha256")
    .update(JSON.stringify(["fitness-agent", connectionId, requestId]))
    .digest("hex");
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
}

test("an OAuth connection is its application with the access it was granted", () => {
  const writeOnly = { read: false, write: true, targets: false, plan: false };
  const both = grantConnection("client_identity", full);
  const writer = grantConnection("client_identity", writeOnly);
  expect(both).toEqual({
    connectionId: 'oauth_access:["client_identity",["read","write","targets"]]',
    requestScope: "oauth_token:client_identity",
  });
  expect(writer.connectionId).toBe(
    'oauth_access:["client_identity",["write"]]',
  );
  expect(writer.requestScope).toBe(both.requestScope);
  expect(grantConnection("client_identity", writeOnly)).toEqual(writer);
  // No client ID names another client's connection, or one an earlier
  // release named oauth_token:<client ID>.
  const url = "https://client.example/metadata";
  expect(grantConnection(url, writeOnly).connectionId).not.toBe(
    grantConnection(`${url}:write`, writeOnly).connectionId,
  );
  expect(grantConnection(url, writeOnly).connectionId).not.toMatch(
    /^oauth_token:/,
  );
});

test.skipIf(!configured)(
  "an OAuth application's grant with other access neither changes its entries nor repeats its requests",
  async () => {
    const writeOnly = { read: false, write: true, targets: false, plan: false };
    const readWrite = await connect(identityOwner, {
      ...full,
      ...grantConnection("client_identity", full),
    });
    const writer = await connect(identityOwner, {
      ...writeOnly,
      ...grantConnection("client_identity", writeOnly),
    });
    const receipt = z.object({ added: z.array(entry) });
    const date = addDays(today, -1);
    const meals = (name: string) => ({
      requestId: key(),
      date,
      meals: [{ name, calories: 300, protein: 20 }],
    });
    // The read and write grant's entry stays out of the write-only grant's reach.
    const shared = await readWrite.call(
      "fitness_add_meals",
      meals("Grant breakfast"),
      receipt,
    );
    const sharedMeal = shared.added[0];
    if (!sharedMeal) throw new Error("Expected a meal.");
    expect(
      await writer.failure("fitness_update_meal", {
        requestId: key(),
        id: sharedMeal.id,
        revision: sharedMeal.revision,
        calories: 900,
      }),
    ).toContain("this connection's latest receipts");
    expect(
      await writer.failure("fitness_undo_last_addition", { requestId: key() }),
    ).toBeTruthy();
    // A reconnect with the same access is the same connection.
    const own = await writer.call(
      "fitness_add_meals",
      meals("Grant lunch"),
      receipt,
    );
    const ownMeal = own.added[0];
    if (!ownMeal) throw new Error("Expected a meal.");
    const reconnected = await connect(identityOwner, {
      ...writeOnly,
      ...grantConnection("client_identity", writeOnly),
    });
    await reconnected.call(
      "fitness_update_meal",
      {
        requestId: key(),
        id: ownMeal.id,
        revision: ownMeal.revision,
        calories: 350,
      },
      anything,
    );
    // A request ID the other grant used is refused, not repeated.
    const before = (await loadRecords(identityOwner)).length;
    const repeated = meals("Grant dinner");
    await readWrite.call("fitness_add_meals", repeated, receipt);
    expect(await writer.failure("fitness_add_meals", repeated)).toContain(
      "already used for a different change",
    );
    expect(await loadRecords(identityOwner)).toHaveLength(before + 1);
    // Its receipt stays where earlier releases look for the application's
    // request IDs, and records the connection, so an earlier release
    // refuses the retry too rather than saving the meal again.
    const earlierForm = (input: object) =>
      createHash("sha256")
        .update(JSON.stringify({ tool: "add_meals", input, read: true }))
        .digest("hex");
    const [saved] = await database()`
      SELECT fingerprint FROM fitness_operations
      WHERE owner_id=${identityOwner}
        AND id=${connectionReceipt("oauth_token:client_identity", repeated.requestId)}`;
    expect(saved?.fingerprint).toEqual(expect.any(String));
    expect(saved?.fingerprint).not.toBe(
      earlierForm({ date, meals: repeated.meals }),
    );
    // A receipt an earlier release saved for the application doesn't say
    // which grant saved it, so no grant gets its result back, including
    // grants with the same read access.
    const earlier = key();
    const earlierInput = { date, meals: meals("Grant snack").meals };
    const earlierResult = { date, added: [sharedMeal] };
    await changeOnce(
      identityOwner,
      {
        id: connectionReceipt("oauth_token:client_identity", earlier),
        fingerprint: earlierForm(earlierInput),
      },
      async () => ({ full: earlierResult, receipt: earlierResult }),
    );
    const planner = await connect(identityOwner, {
      ...full,
      plan: true,
      ...grantConnection("client_identity", { ...full, plan: true }),
    });
    for (const grant of [readWrite, planner])
      expect(
        await grant.failure("fitness_add_meals", {
          ...earlierInput,
          requestId: earlier,
        }),
      ).toBe(
        "An earlier version of Fitness saved this request. Check the entry in Fitness before sending it again.",
      );
    expect(await loadRecords(identityOwner)).toHaveLength(before + 1);
    const stored = await loadRecords(identityOwner);
    expect(stored.find(({ id }) => id === sharedMeal.id)?.data).toMatchObject({
      calories: 300,
    });
  },
);

test.skipIf(!configured)(
  "an API key's receipt from an earlier release still answers its exact retry",
  async () => {
    const connectionId = "api_key:identity_key";
    const keyed = await connect(identityOwner, full, connectionId);
    const requestId = key();
    const input = {
      date: addDays(today, -3),
      meals: [{ name: "Key breakfast", calories: 310, protein: 21 }],
    };
    const earlierResult = { date: input.date, added: [] };
    await changeOnce(
      identityOwner,
      {
        id: connectionReceipt(connectionId, requestId),
        fingerprint: createHash("sha256")
          .update(JSON.stringify({ tool: "add_meals", input, read: true }))
          .digest("hex"),
      },
      async () => ({ full: earlierResult, receipt: earlierResult }),
    );
    const before = await loadRecords(identityOwner);
    expect(
      await keyed.call("fitness_add_meals", { ...input, requestId }, anything),
    ).toEqual(earlierResult);
    expect(await loadRecords(identityOwner)).toEqual(before);
  },
);

test.skipIf(!configured)(
  "a run links to its planned session only once Fitness stores records contract 7",
  async () => {
    const { call, failure } = await connect(identityOwner, {
      ...full,
      plan: true,
    });
    const help = z.object({ runLinksSaved: z.boolean() });
    const date = addDays(today, -2);
    const linked = {
      date,
      minutes: 30,
      distanceKm: 5,
      planSessionId: regularSessionId,
    };
    await storeContractForTests(6);
    try {
      // Planned runs on dates use records contract 6.
      const fresh = await loadRecords(identityOwner);
      if (!fresh.some(({ id }) => id === settingsId))
        await saveRecord(identityOwner, {
          operationId: key(),
          id: settingsId,
          revision: 0,
          data: {
            ...defaultSettings(addDays(today, -21), timezone),
            dayPlans: {
              [date]: {
                type: "run",
                routine: null,
                run: {
                  name: "Easy endurance",
                  steps: [{ name: "Run", metric: "time", target: 1800 }],
                },
              },
            },
          },
        });
      expect(await call("fitness_help", {}, help)).toEqual(
        expect.objectContaining({ runLinksSaved: false }),
      );
      expect(
        await failure("fitness_log_run", { requestId: key(), ...linked }),
      ).toBe(
        "Linking a run to a planned session is available when Fitness stores records contract 7. Log the run without planSessionId.",
      );
      await storeContractForTests(7);
      expect(await call("fitness_help", {}, help)).toEqual(
        expect.objectContaining({ runLinksSaved: true }),
      );
      expect(
        await call(
          "fitness_log_run",
          { requestId: key(), ...linked },
          z.object({ run: entry.extend({ planSessionId: z.string() }) }),
        ),
      ).toMatchObject({ run: { planSessionId: regularSessionId } });
    } finally {
      await storeContractForTests(4);
    }
  },
);

test.skipIf(!configured)(
  "undo removes one unchanged addition batch and respects its connection",
  async () => {
    const date = addDays(today, -13);
    const { call, failure } = await connect(summariesOwner, full, "test:undo");
    const batch = await call(
      "fitness_add_meals",
      {
        requestId: key(),
        date,
        meals: [
          { name: "Toast", calories: 100, protein: 4 },
          { name: "Coffee", calories: 5, protein: 0 },
        ],
      },
      added,
    );
    const other = await connect(summariesOwner, full, "test:unrelated");
    expect(
      await other.failure("fitness_undo_last_addition", { requestId: key() }),
    ).toContain("no recent addition");
    const request = { requestId: key() };
    const removed = { removed: batch.added.map(({ id }) => id) };
    expect(await call("fitness_undo_last_addition", request, anything)).toEqual(
      removed,
    );
    expect(await call("fitness_undo_last_addition", request, anything)).toEqual(
      removed,
    );
    expect(
      await failure("fitness_undo_last_addition", { requestId: key() }),
    ).toContain("no recent addition");
    expect((await call("fitness_get_day", { date }, day)).food.meals).toEqual(
      [],
    );

    const editedBatch = await call(
      "fitness_add_meals",
      {
        requestId: key(),
        date,
        meals: [
          { name: "Toast", calories: 100, protein: 4 },
          { name: "Coffee", calories: 5, protein: 0 },
        ],
      },
      added,
    );
    const changed = editedBatch.added[1];
    if (!changed) throw new Error("Expected a meal to edit.");
    await other.call(
      "fitness_update_meal",
      {
        requestId: key(),
        id: changed.id,
        revision: changed.revision,
        calories: 10,
      },
      anything,
    );
    expect(
      await failure("fitness_undo_last_addition", { requestId: key() }),
    ).toContain("changed");
    expect(
      (await call("fitness_get_day", { date }, day)).food.meals,
    ).toHaveLength(2);
  },
);

test.skipIf(!configured)(
  "records nutrition sources and scales saved portions after contract qualification",
  async () => {
    const { call, failure } = await connect(
      summariesOwner,
      full,
      "test:provenance",
    );
    const nutrition = { source: "label", confidence: "high" };
    const template = {
      name: "Plain yoghurt",
      calories: 130,
      protein: 13,
      servingGrams: 130,
      nutrition,
    };
    const save = { requestId: key(), savedMeals: [template] };
    expect(await failure("fitness_add_saved_meals", save)).toContain(
      "can't read yet",
    );
    expect(await call("fitness_help", {}, anything)).toMatchObject({
      mealDetailsSaved: false,
    });
    await storeContractForTests(8);
    try {
      expect(await call("fitness_help", {}, anything)).toMatchObject({
        mealDetailsSaved: true,
      });
      const result = await call("fitness_add_saved_meals", save, savedAdded);
      const saved = result.added[0];
      if (!saved) throw new Error("Expected a saved portion.");
      expect(
        await call(
          "fitness_search_meals",
          { query: "yoghurt", source: "saved" },
          anything,
        ),
      ).toMatchObject({
        meals: [{ id: saved.id, servingGrams: 130, nutrition }],
      });
      const date = addDays(today, -11);
      const logged = await call(
        "fitness_add_meals",
        {
          requestId: key(),
          date,
          meals: [{ savedMealId: saved.id, grams: 140 }],
        },
        added.extend({ added: z.array(anything) }),
      );
      expect(logged.added).toMatchObject([
        { calories: 140, protein: 14, nutrition },
      ]);
      const record = entry.parse(logged.added[0]);
      const changed = await call(
        "fitness_update_meal",
        {
          requestId: key(),
          id: record.id,
          revision: record.revision,
          calories: 180,
        },
        anything,
      );
      expect(changed.updated).not.toHaveProperty("nutrition");
      expect(
        await call(
          "fitness_search_meals",
          { query: "yoghurt", source: "saved" },
          anything,
        ),
      ).toMatchObject({
        meals: [{ id: saved.id, servingGrams: 130, nutrition }],
      });

      const cereal = {
        name: "Muesli",
        calories: 350,
        protein: 19,
        servingGrams: 100,
      };
      const original = await call(
        "fitness_add_saved_meals",
        { requestId: key(), savedMeals: [cereal] },
        savedAdded,
      );
      const labelled = { ...cereal, nutrition };
      const labelledResult = await call(
        "fitness_add_saved_meals",
        { requestId: key(), savedMeals: [labelled] },
        savedAdded,
      );
      expect(labelledResult.added).toHaveLength(1);
      expect(labelledResult.added[0]?.id).not.toEqual(original.added[0]?.id);
      expect(
        await call(
          "fitness_add_saved_meals",
          { requestId: key(), savedMeals: [labelled] },
          anything,
        ),
      ).toMatchObject({
        added: [],
        alreadySaved: [{ id: labelledResult.added[0]?.id, nutrition }],
      });
      const resized = await call(
        "fitness_update_saved_meal",
        {
          requestId: key(),
          id: saved.id,
          revision: saved.revision,
          servingGrams: 260,
        },
        z.object({ updated: anything }),
      );
      expect(resized.updated).toMatchObject({ servingGrams: 260 });
      expect(resized.updated).not.toHaveProperty("nutrition");
      const scaled = await call(
        "fitness_add_meals",
        {
          requestId: key(),
          date,
          meals: [{ savedMealId: saved.id, grams: 100 }],
        },
        z.object({ added: z.array(anything) }),
      );
      expect(scaled.added[0]).toMatchObject({ calories: 50, protein: 5 });
      expect(scaled.added[0]).not.toHaveProperty("nutrition");
    } finally {
      await storeContractForTests(4);
    }
  },
);
