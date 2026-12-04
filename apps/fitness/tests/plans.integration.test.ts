import { applySchema } from "./apply-schema";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { database } from "../src/server/db";
import type { AgentAccess } from "../src/server/auth";
import { createFitnessMcpServer, setUpTraining } from "../src/server/mcp";
import { advertisedScopes } from "../src/server/mcp-http";
import {
  ProposalReviewStale,
  StoreRuleError,
  decideProposal,
  loadRecords,
  pendingProposal,
  proposalServed,
  saveRecord,
  compactAccountReceipts,
  receiptRetentionDays,
} from "../src/server/store";
import { setMinimumAppContractForTests } from "../src/server/contract";
import { ReaderOutdated } from "../src/server/contract-errors";
import { storeContractForTests } from "./stored-contract";
import { exportResponse } from "../src/server/export";
import {
  addDays,
  createWorkout,
  defaultSettings,
  localDate,
  mondayOf,
  scheduledSessions,
  settingsId,
} from "@bent/fitness-contracts/domain";
import type { CustomExercise, Settings } from "@bent/fitness-contracts/domain";
import { catalogue } from "@bent/fitness-contracts/catalogue";
import { customPrescription } from "@bent/fitness-contracts/custom";
import { storedExercises } from "@bent/fitness-contracts";
import {
  proposalAdditions,
  planProposalRecordSchema,
  proposalPageVersion,
  proposalRunSchedule,
  reviewPlan,
} from "@bent/fitness-contracts/proposal";
import type { StructuredRun } from "@bent/fitness-contracts/running";

const configured = Boolean(process.env.FITNESS_TEST_DATABASE_URL);
if (process.env.CI && !configured)
  throw new Error("FITNESS_TEST_DATABASE_URL is required in CI.");
if (configured)
  process.env.DATABASE_URL = process.env.FITNESS_TEST_DATABASE_URL;
const owners = Array.from(
  { length: 9 },
  () => "integration:" + crypto.randomUUID(),
);
const [
  planner,
  newcomer,
  decider,
  dismisser,
  profiler,
  refused,
  writer,
  additive,
  voiced,
] = owners as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
  string,
];
const previewOwner = "integration:" + crypto.randomUUID();
const timezone = "Australia/Brisbane";
const today = localDate(timezone);
const yesterday = addDays(today, -1);
const tomorrow = addDays(today, 1);
const plan: AgentAccess = {
  read: false,
  write: false,
  targets: false,
  plan: true,
};

function settings(): Settings {
  return {
    ...defaultSettings(addDays(today, -28), timezone),
    dayPlans: {
      [yesterday]: { type: "rest", routine: null },
      [tomorrow]: { type: "run", routine: null },
    },
  };
}
beforeAll(async () => {
  if (!configured) return;
  await applySchema(database());
  for (const owner of [
    planner,
    decider,
    dismisser,
    profiler,
    refused,
    writer,
    additive,
    voiced,
    previewOwner,
  ])
    await saveRecord(owner, {
      operationId: crypto.randomUUID(),
      id: settingsId,
      revision: 0,
      data: settings(),
    });
});
afterEach(() => setMinimumAppContractForTests());
afterAll(async () => {
  if (!configured) return;
  const sql = database();
  for (const owner of [...owners, previewOwner]) {
    await sql`DELETE FROM fitness_plan_proposals WHERE owner_id=${owner}`;
    await sql`DELETE FROM fitness_operations WHERE owner_id=${owner}`;
    await sql`DELETE FROM fitness_records WHERE owner_id=${owner}`;
    await sql`DELETE FROM fitness_accounts WHERE owner_id=${owner}`;
  }
});

const toolResult = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  structuredContent: z.unknown().optional(),
});
async function connect(owner: string, access = plan) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([
    createFitnessMcpServer(owner, {
      ...access,
      connectionId: "test:planner",
    }).connect(serverSide),
    client.connect(clientSide),
  ]);
  async function invoke(name: string, args: Record<string, unknown>) {
    return toolResult.parse(await client.callTool({ name, arguments: args }));
  }
  return {
    client,
    instructions: () => client.getInstructions() ?? "",
    async call<T>(
      name: string,
      args: Record<string, unknown>,
      schema: z.ZodType<T>,
    ) {
      const result = await invoke(name, args);
      if (result.isError)
        throw new Error(result.content.find((c) => c.type === "text")?.text);
      return schema.parse(result.structuredContent);
    },
    async failure(name: string, args: Record<string, unknown>) {
      const result = await invoke(name, args);
      expect(result.isError).toBe(true);
      return result.content.find((c) => c.type === "text")?.text ?? "";
    },
  };
}
const key = () => crypto.randomUUID();
const proposal = {
  summary: "Three full-body sessions a week that fit 45 minutes.",
  goal: "Get stronger",
  schedule: [
    "strength",
    "rest",
    "strength",
    "run",
    "strength",
    "rest",
    "rest",
  ] as Settings["schedule"],
  routines: [
    {
      name: "Full body A",
      exercises: [
        { id: "squat", sets: 3, min: 8, max: 10 },
        { id: "bench", sets: 3, min: 8, max: 10 },
        { id: "row", sets: 3, min: 10, max: 12, rest: 90 },
      ],
    },
    {
      name: "Full body B",
      exercises: [
        { id: "rdl", sets: 3, min: 8, max: 10 },
        { id: "press", sets: 3, min: 8, max: 10 },
        { id: "plank", sets: 2, min: 30, max: 45 },
      ],
    },
  ],
};
const summary = z.object({
  id: z.uuid(),
  status: z.string(),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
  summary: z.string(),
});
const proposed = z.object({
  proposal: summary,
  warnings: z.array(z.object({ path: z.string(), message: z.string() })),
  reviewUrl: z.string().nullable(),
});
const trainingPlan = z.object({
  today: z.string(),
  plan: z
    .object({
      schedule: z.array(z.string()),
      routines: z.array(
        z.object({
          name: z.string(),
          exercises: z.array(z.object({ id: z.string(), name: z.string() })),
        }),
      ),
      profile: z.record(z.string(), z.unknown()),
    })
    .nullable(),
  profileSaved: z.boolean(),
  customExercisesSaved: z.boolean(),
  pendingProposal: summary.nullable(),
});
const settingsOf = async (owner: string) =>
  (await loadRecords(owner)).find((r) => r.id === settingsId);
/** Accepts a proposal as reviewed against the account's current settings. */
const accept = async (owner: string, id: string) =>
  decideProposal(owner, id, {
    status: "accepted",
    reviewedRevision: (await settingsOf(owner))?.revision ?? 0,
  });
const dismiss = (owner: string, id: string) =>
  decideProposal(owner, id, { status: "dismissed" });

test("assistants are told to request fitness:plan once Clerk issues it", () => {
  const before = process.env.FITNESS_PLAN_SCOPE;
  try {
    delete process.env.FITNESS_PLAN_SCOPE;
    expect(advertisedScopes()).not.toContain("fitness:plan");
    process.env.FITNESS_PLAN_SCOPE = "enabled";
    expect(advertisedScopes()).toContain("fitness:plan");
  } finally {
    if (before === undefined) delete process.env.FITNESS_PLAN_SCOPE;
    else process.env.FITNESS_PLAN_SCOPE = before;
  }
});

test.skipIf(!configured)(
  "a plan connection lists the planning tools and the set-up prompt",
  async () => {
    // Below contract 3 the planning profile isn't offered.
    setMinimumAppContractForTests(2);
    const { client, instructions } = await connect(planner);
    const tools = (await client.listTools()).tools;
    expect(tools.map((t) => t.name).sort()).toEqual([
      "fitness_get_plan_proposal",
      "fitness_get_training_plan",
      "fitness_help",
      "fitness_list_exercises",
      "fitness_propose_plan",
      "fitness_update_run_cues",
    ]);
    // The planning profile is offered once every served app build reads it.
    const input = tools.find((t) => t.name === "fitness_propose_plan")
      ?.inputSchema.properties;
    expect(Object.keys(input ?? {})).not.toContain("profile");
    expect(
      tools.find((t) => t.name === "fitness_propose_plan")?.inputSchema
        .additionalProperties,
    ).toBe(false);
    expect(instructions()).toContain("fitness_propose_plan");
    const prompts = (await client.listPrompts()).prompts.map((p) => p.name);
    expect(prompts).toEqual(["set_up_training"]);
    const prompt = await client.getPrompt({ name: "set_up_training" });
    expect(prompt.messages[0]?.content).toEqual({
      type: "text",
      text: setUpTraining,
    });

    setMinimumAppContractForTests(3);
    const later = await connect(planner);
    const offered = (await later.client.listTools()).tools.find(
      (t) => t.name === "fitness_propose_plan",
    )?.inputSchema.properties;
    expect(Object.keys(offered ?? {})).toContain("profile");

    const other = await connect(planner, { ...plan, plan: false, read: true });
    const names = (await other.client.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain("fitness_propose_plan");
    expect(other.instructions()).not.toContain("fitness_propose_plan");
  },
);

test.skipIf(!configured)(
  "the connector chooses whether Apple Watch speaks run cues",
  async () => {
    const { call, failure, instructions } = await connect(voiced);
    expect(instructions()).toContain("fitness_update_run_cues");
    const cues = z.object({
      runCues: z.object({ speakOnWatch: z.boolean() }).nullable(),
      runCuesSaved: z.boolean(),
    });
    const quiet = { requestId: key(), speakOnWatch: false };
    await storeContractForTests(8);
    try {
      expect(await call("fitness_get_training_plan", {}, cues)).toEqual({
        runCues: { speakOnWatch: true },
        runCuesSaved: false,
      });
      expect(await failure("fitness_update_run_cues", quiet)).toContain(
        "can't save this choice yet",
      );
      await storeContractForTests(9);
      const saved = z.object({
        runCues: z.object({ speakOnWatch: z.boolean() }),
      });
      expect(
        await call(
          "fitness_update_run_cues",
          { ...quiet, requestId: key() },
          saved,
        ),
      ).toEqual({ runCues: { speakOnWatch: false } });
      const stored = await settingsOf(voiced);
      if (stored?.data.kind !== "settings")
        throw new Error("Expected settings.");
      expect(stored.data.watchSpeech).toBe(false);
      expect(await call("fitness_get_training_plan", {}, cues)).toEqual({
        runCues: { speakOnWatch: false },
        runCuesSaved: true,
      });
      // The same choice again keeps the revision.
      await call(
        "fitness_update_run_cues",
        { requestId: key(), speakOnWatch: false },
        saved,
      );
      expect((await settingsOf(voiced))?.revision).toBe(stored.revision);
      await call(
        "fitness_update_run_cues",
        { requestId: key(), speakOnWatch: true },
        saved,
      );
      const spoken = await settingsOf(voiced);
      if (spoken?.data.kind !== "settings")
        throw new Error("Expected settings.");
      expect(spoken.data.watchSpeech).toBe(true);
    } finally {
      await storeContractForTests(4);
    }
  },
);

test.skipIf(!configured)(
  "the catalogue and current plan are available to plan from",
  async () => {
    const { call } = await connect(planner);
    const list = () =>
      call(
        "fitness_list_exercises",
        {},
        z.object({
          exercises: z.array(
            z.object({
              id: z.string(),
              aliases: z.array(z.string()),
              illustrated: z.boolean(),
              equipment: z.array(z.string()),
            }),
          ),
          equipment: z.array(z.object({ id: z.string(), name: z.string() })),
        }),
      );
    // While Fitness stores contract 4, it lists only exercises it can save.
    const four = await list();
    expect(four.exercises.map((e) => e.id)).toEqual(
      storedExercises(catalogue, 4).map((e) => e.id),
    );
    expect(four.exercises.map((e) => e.id)).not.toContain("leg-press");
    setMinimumAppContractForTests(5);
    const listed = await list();
    expect(listed.exercises.map((e) => e.id)).toEqual(
      catalogue.map((e) => e.id),
    );
    expect(listed.exercises.find((e) => e.id === "squat")).toMatchObject({
      aliases: ["Dumbbell goblet squat"],
      illustrated: true,
    });
    expect(listed.exercises.find((e) => e.id === "leg-press")).toMatchObject({
      illustrated: false,
    });
    expect(listed.equipment.find((e) => e.id === "dumbbells")?.name).toBe(
      "Dumbbells",
    );
    const current = await call("fitness_get_training_plan", {}, trainingPlan);
    expect(current).toMatchObject({
      today,
      profileSaved: true,
      customExercisesSaved: true,
      pendingProposal: null,
      plan: {
        routines: [{ name: "Strength A" }, { name: "Strength B" }],
        profile: {},
      },
    });
  },
);

test.skipIf(!configured)(
  "assistants are refused while Fitness stores a newer contract than this deployment understands",
  async () => {
    const { failure } = await connect(planner);
    await storeContractForTests(10);
    try {
      for (const [name, args] of [
        ["fitness_get_training_plan", {}],
        ["fitness_list_exercises", {}],
        ["fitness_propose_plan", { requestId: key(), ...proposal }],
      ] as const)
        expect(await failure(name, args)).toBe(
          "Fitness is being updated. Try again shortly.",
        );
    } finally {
      await storeContractForTests(4);
    }
  },
);

test.skipIf(!configured)(
  "proposing a plan records it for review without changing the account",
  async () => {
    const { call } = await connect(planner);
    const before = await settingsOf(planner);
    const requestId = key();
    const first = await call(
      "fitness_propose_plan",
      { requestId, ...proposal },
      proposed,
    );
    expect(first.proposal).toMatchObject({
      status: "pending",
      decidedAt: null,
      summary: proposal.summary,
    });
    expect(first.reviewUrl).toEndWith("/proposal");
    expect(await settingsOf(planner)).toEqual(before);
    // A retry returns the same proposal.
    const retry = await call(
      "fitness_propose_plan",
      { requestId, ...proposal },
      proposed,
    );
    expect(retry).toEqual(first);
    // Its receipt keeps the result past the window other requests have,
    // including the form earlier releases stored, without `keep` and with
    // both halves.
    for (const earlierForm of [false, true]) {
      if (earlierForm)
        await database()`UPDATE fitness_operations SET result = jsonb_build_object('full', (result->'full') || (result->'receipt'), 'receipt', (result->'full') || (result->'receipt')) WHERE owner_id=${planner} AND result ? 'keep'`;
      await database()`UPDATE fitness_operations SET created_at = created_at - make_interval(days => ${receiptRetentionDays + 1}) WHERE owner_id=${planner}`;
      expect(
        await call(
          "fitness_propose_plan",
          { requestId, ...proposal },
          proposed,
        ),
      ).toEqual(first);
      while ((await compactAccountReceipts(planner, 100)) > 0);
      expect(
        await call(
          "fitness_propose_plan",
          { requestId, ...proposal },
          proposed,
        ),
      ).toEqual(first);
    }
    const [kept] =
      await database()`SELECT count(*)::int AS n FROM fitness_operations WHERE owner_id=${planner} AND result->'full' ? 'reviewUrl' AND result->'receipt' ? 'reviewUrl' AND NOT result ? 'keep'`;
    expect(kept?.n).toBe(1);
    const current = await call("fitness_get_training_plan", {}, trainingPlan);
    expect(current.pendingProposal?.id).toBe(first.proposal.id);

    // A new proposal replaces the one still pending.
    const second = await call(
      "fitness_propose_plan",
      { requestId: key(), ...proposal, summary: "A shorter week." },
      proposed,
    );
    expect(second.proposal.id).not.toBe(first.proposal.id);
    const replaced = await call(
      "fitness_get_plan_proposal",
      { id: first.proposal.id },
      summary,
    );
    expect(replaced.status).toBe("replaced");
    expect((await pendingProposal(planner))?.id).toBe(second.proposal.id);
    expect(await settingsOf(planner)).toEqual(before);
  },
);

test.skipIf(!configured)(
  "plans that don't fit are refused with every problem",
  async () => {
    const { failure } = await connect(refused);
    const text = await failure("fitness_propose_plan", {
      requestId: key(),
      ...proposal,
      routines: [
        {
          name: "Gym",
          exercises: [
            { id: "deadlift", sets: 3, min: 5, max: 5 },
            { id: "hip-thrust", sets: 3, min: 8, max: 12 },
          ],
        },
      ],
    });
    expect(text).toBe(
      "routines.0.exercises.0.id: Gym: deadlift is not in the exercise catalogue.\nroutines.0.exercises.1.id: Gym: hip-thrust is not in the exercise catalogue.",
    );
    expect(
      await failure("fitness_propose_plan", {
        requestId: key(),
        ...proposal,
        routines: [
          {
            name: "Legs",
            exercises: [{ id: "squat", sets: 3, min: 8.5, max: 10 }],
          },
        ],
      }),
    ).toContain("use whole numbers for the Goblet squat rep range");
    expect(await pendingProposal(refused)).toBeNull();

    const { failure: withoutSettings } = await connect(newcomer);
    expect(
      await withoutSettings("fitness_propose_plan", {
        requestId: key(),
        ...proposal,
      }),
    ).toBe("Set up Fitness in the app before proposing a plan.");
  },
);

test.skipIf(!configured)(
  "accepting a proposal replaces the plan from today on",
  async () => {
    const { call } = await connect(decider);
    const before = await settingsOf(decider);
    const { proposal: made } = await call(
      "fitness_propose_plan",
      { requestId: key(), ...proposal },
      proposed,
    );
    // A review of settings that have since changed can't be accepted.
    expect(
      decideProposal(decider, made.id, {
        status: "accepted",
        reviewedRevision: (before?.revision ?? 0) - 1,
      }),
    ).rejects.toBeInstanceOf(ProposalReviewStale);
    expect((await pendingProposal(decider))?.id).toBe(made.id);
    const accepted = await accept(decider, made.id);
    expect(accepted.status).toBe("accepted");
    expect(accepted.decidedAt).not.toBeNull();
    const after = await settingsOf(decider);
    if (after?.data.kind !== "settings" || before?.data.kind !== "settings")
      throw new Error("Expected settings.");
    expect(after.revision).toBe(before.revision + 1);
    expect(after.data.schedule).toEqual(proposal.schedule);
    expect(after.data.goal).toBe("Get stronger");
    expect(after.data.routines.map((r) => r.id)).toEqual(
      accepted.plan.routines?.map((r) => r.id) ?? [],
    );
    expect(after.data.routines[0]?.exercises.map((e) => e.name)).toEqual([
      "Goblet squat",
      "Flat dumbbell bench press",
      "Supported one-arm row",
    ]);
    expect(after.data.dayPlans).toEqual({
      [yesterday]: { type: "rest", routine: null },
    });
    expect(after.data.startDate).toBe(before.data.startDate);
    expect(after.data.calories).toBe(before.data.calories);

    // Repeating the decision returns the same result; a different one is refused.
    expect(await accept(decider, made.id)).toEqual(accepted);
    // A client that lost the reply resends the revision it reviewed.
    expect(
      await decideProposal(decider, made.id, {
        status: "accepted",
        reviewedRevision: before.revision,
      }),
    ).toEqual(accepted);
    expect((await settingsOf(decider))?.revision).toBe(after.revision);
    expect(dismiss(decider, made.id)).rejects.toThrow(
      new StoreRuleError("This plan proposal was accepted."),
    );
    expect(accept(decider, crypto.randomUUID())).rejects.toThrow(
      new StoreRuleError("This plan proposal is no longer available."),
    );
    const status = await call(
      "fitness_get_plan_proposal",
      { id: made.id },
      summary,
    );
    expect(status.status).toBe("accepted");
  },
);

test.skipIf(!configured)("dismissing a proposal keeps the plan", async () => {
  const { call } = await connect(dismisser);
  const before = await settingsOf(dismisser);
  const first = await call(
    "fitness_propose_plan",
    { requestId: key(), ...proposal },
    proposed,
  );
  const second = await call(
    "fitness_propose_plan",
    { requestId: key(), ...proposal },
    proposed,
  );
  expect(accept(dismisser, first.proposal.id)).rejects.toThrow(
    new StoreRuleError("This plan proposal was replaced by a newer proposal."),
  );
  const dismissed = await dismiss(dismisser, second.proposal.id);
  expect(dismissed.status).toBe("dismissed");
  expect(await settingsOf(dismisser)).toEqual(before);
  expect(await pendingProposal(dismisser)).toBeNull();

  // Another account can't read or decide this account's proposals.
  const stranger = await connect(planner);
  expect(
    await stranger.failure("fitness_get_plan_proposal", {
      id: second.proposal.id,
    }),
  ).toBe("No plan proposal has this ID.");
  expect(accept(planner, second.proposal.id)).rejects.toThrow(
    new StoreRuleError("This plan proposal is no longer available."),
  );

  // The account export includes its proposals with their status.
  const exported = (await (await exportResponse(dismisser)).json()) as {
    planProposals: { id: string; status: string }[];
  };
  expect(
    exported.planProposals.map(({ id, status }) => ({ id, status })),
  ).toEqual([
    { id: first.proposal.id, status: "replaced" },
    { id: second.proposal.id, status: "dismissed" },
  ]);
});

test.skipIf(!configured)(
  "a planning profile is saved only while every served build reads it",
  async () => {
    const withProfile = {
      ...proposal,
      profile: {
        experience: "returning",
        sessionMinutes: 45,
        availableEquipment: ["dumbbells", "adjustable-bench"],
        limitations: "Sore left shoulder overhead.",
      },
    };
    // Below contract 3 the tool doesn't offer a profile and refuses one sent
    // anyway, so an assistant never reports a profile Fitness didn't keep.
    setMinimumAppContractForTests(2);
    const early = await connect(profiler);
    expect(
      await early.failure("fitness_propose_plan", {
        requestId: key(),
        ...withProfile,
      }),
    ).toContain("profile");
    expect(await pendingProposal(profiler)).toBeNull();

    setMinimumAppContractForTests(3);
    const { call } = await connect(profiler);
    const made = await call(
      "fitness_propose_plan",
      { requestId: key(), ...withProfile },
      proposed,
    );
    // The press needs an adjustable bench, which the list includes, and each
    // session fits 45 minutes, so nothing needs a warning.
    expect(made.warnings).toEqual([]);

    // A proposal made while the profile could be saved is refused once it can't.
    setMinimumAppContractForTests(2);
    expect(accept(profiler, made.proposal.id)).rejects.toThrow(
      new StoreRuleError(
        "This change uses fields the bent Fitness app can't read yet. Remove them and try again.",
      ),
    );
    expect((await pendingProposal(profiler))?.id).toBe(made.proposal.id);

    setMinimumAppContractForTests(3);
    await accept(profiler, made.proposal.id);
    const after = await settingsOf(profiler);
    expect(after?.data).toMatchObject({
      experience: "returning",
      sessionMinutes: 45,
      availableEquipment: ["dumbbells", "adjustable-bench"],
    });
  },
);

const sledPush: CustomExercise = {
  id: "custom-sled-push",
  name: "Sled Push",
  equipment: [],
  load: "machine",
  pattern: "carry",
  muscles: ["quads", "glutes"],
  mode: "seconds",
  side: false,
  sets: 3,
  min: 20,
  max: 30,
  rest: 120,
  setup: "Load the sled lightly and hold the upright handles.",
  steps: ["Lean in with straight arms.", "Drive forward with short steps."],
  avoid: "Keep your back flat and stop if your lower back aches.",
};
const withCustom = {
  ...proposal,
  customExercises: [sledPush],
  routines: [
    proposal.routines[0],
    {
      name: "Full body B",
      exercises: [
        { id: "rdl", sets: 3, min: 8, max: 10 },
        { id: sledPush.id, sets: 3, min: 20, max: 30 },
      ],
    },
  ],
};

test.skipIf(!configured)(
  "custom exercises are offered and saved only while every served build shows them",
  async () => {
    setMinimumAppContractForTests(3);
    const early = await connect(writer);
    const input = (await early.client.listTools()).tools.find(
      (t) => t.name === "fitness_propose_plan",
    )?.inputSchema.properties;
    expect(Object.keys(input ?? {})).toContain("profile");
    expect(Object.keys(input ?? {})).not.toContain("customExercises");
    expect(early.instructions()).not.toContain("custom exercise");
    expect(
      await early.failure("fitness_propose_plan", {
        requestId: key(),
        ...withCustom,
      }),
    ).toContain("customExercises");
    expect(await pendingProposal(writer)).toBeNull();

    setMinimumAppContractForTests();
    const { client, call, failure, instructions } = await connect(writer);
    const offered = (await client.listTools()).tools.find(
      (t) => t.name === "fitness_propose_plan",
    )?.inputSchema.properties;
    expect(Object.keys(offered ?? {})).toContain("customExercises");
    expect(instructions()).toContain("customExercises");
    const catalogueOptions = await call(
      "fitness_list_exercises",
      {},
      z.object({ customMovements: z.array(z.string()) }),
    );
    expect(catalogueOptions.customMovements).toContain("sled-push");
    // A custom exercise the catalogue already has is refused.
    expect(
      await failure("fitness_propose_plan", {
        requestId: key(),
        ...withCustom,
        customExercises: [
          {
            ...sledPush,
            id: "custom-goblet-squat",
            name: "Goblet squats",
            equipment: ["dumbbells"],
            load: "dumbbell",
            mode: "reps",
            min: 8,
            max: 12,
          },
          sledPush,
        ],
        routines: [
          ...withCustom.routines,
          {
            name: "Legs",
            exercises: [
              { id: "custom-goblet-squat", sets: 3, min: 8, max: 12 },
            ],
          },
        ],
      }),
    ).toContain("in the exercise catalogue as squat");
    const made = await call(
      "fitness_propose_plan",
      {
        requestId: key(),
        ...withCustom,
        customExercises: [{ ...sledPush, movement: "sled-push" }],
      },
      proposed,
    );
    const sql = database();
    const demand = async () =>
      sql`SELECT requests FROM fitness_custom_exercise_demand WHERE name='sled-push' AND equipment='' AND load='machine' AND pattern='carry'`;
    const before = Number((await demand())[0]?.requests ?? 0);
    await accept(writer, made.proposal.id);
    const saved = await settingsOf(writer);
    if (saved?.data.kind !== "settings") throw new Error("Expected settings.");
    expect(saved.data.customExercises).toEqual([sledPush]);
    expect(
      saved.data.routines[1]?.exercises.find((e) => e.id === sledPush.id),
    ).toMatchObject({ name: "Sled Push", mode: "seconds", load: "machine" });
    expect(Number((await demand())[0]?.requests)).toBe(before + 1);
    const current = await call(
      "fitness_get_training_plan",
      {},
      z.object({
        plan: z.object({ customExercises: z.array(z.unknown()) }),
      }),
    );
    expect(current.plan.customExercises).toEqual([sledPush]);

    // A later plan that keeps the exercise counts nothing new, and one that
    // leaves it out keeps it in the account.
    const again = await call(
      "fitness_propose_plan",
      { requestId: key(), ...withCustom, customExercises: undefined },
      proposed,
    );
    await accept(writer, again.proposal.id);
    expect(Number((await demand())[0]?.requests)).toBe(before + 1);
    const without = await call(
      "fitness_propose_plan",
      { requestId: key(), ...proposal },
      proposed,
    );
    await accept(writer, without.proposal.id);
    const after = await settingsOf(writer);
    expect(
      after?.data.kind === "settings" && after.data.customExercises,
    ).toEqual([sledPush]);
    // A movement outside the published list counts only by its pattern.
    const story: CustomExercise = {
      ...sledPush,
      id: "custom-towel-knee-extension",
      name: "Towel knee extension after my operation last spring",
      load: "bodyweight",
      pattern: "isolation",
      mode: "reps",
      min: 10,
      max: 15,
    };
    const nordicCurl: CustomExercise = {
      ...story,
      id: "custom-assisted-nordic-curl",
      name: "Assisted Nordic curl",
    };
    const long = await call(
      "fitness_propose_plan",
      {
        requestId: key(),
        ...proposal,
        customExercises: [
          { ...story, movement: "my-injury-rehab".repeat(8) },
          { ...nordicCurl, movement: "nordic-curl" },
        ],
        routines: [
          proposal.routines[0],
          {
            name: "Full body B",
            exercises: [story, nordicCurl].map(({ id }) => ({
              id,
              sets: 2,
              min: 10,
              max: 15,
            })),
          },
        ],
      },
      proposed,
    );
    // A newer deployment may know a code this deployment has not published.
    await sql`UPDATE fitness_plan_proposals SET custom_exercise_movements = custom_exercise_movements || ${sql.json({ [story.id]: "future-movement" })} WHERE owner_id=${writer} AND id=${long.proposal.id}`;
    await accept(writer, long.proposal.id);
    expect(
      await sql`SELECT name FROM fitness_custom_exercise_demand WHERE name LIKE 'towel knee%'`,
    ).toHaveLength(0);
    expect(
      await sql`SELECT name FROM fitness_custom_exercise_demand WHERE name='other' AND equipment='' AND load='' AND pattern='isolation'`,
    ).toHaveLength(1);
    expect(
      await sql`SELECT name FROM fitness_custom_exercise_demand WHERE name='nordic-curl' AND load='bodyweight' AND pattern='isolation'`,
    ).toHaveLength(1);
    // The demand rows name no account.
    const columns =
      await sql`SELECT column_name FROM information_schema.columns WHERE table_name='fitness_custom_exercise_demand' AND table_schema=current_schema() ORDER BY ordinal_position`;
    expect(columns.map((c) => c.column_name)).toEqual([
      "name",
      "equipment",
      "load",
      "pattern",
      "requests",
      "first_requested",
      "last_requested",
    ]);
  },
);

test.skipIf(!configured)(
  "an assistant can propose dated and recurring runs without replacing strength routines",
  async () => {
    const { call, failure } = await connect(planner);
    const before = await settingsOf(planner);
    if (before?.data.kind !== "settings") throw new Error("Expected settings.");
    const run: StructuredRun = {
      name: "Track repeats",
      steps: [
        { name: "Warm up", metric: "time", target: 600 },
        {
          name: "Repeat",
          metric: "distance",
          target: 400,
          pace: { fast: 275, slow: 300 },
        },
      ],
    };
    const date = addDays(today, 7);
    const proposal = {
      summary: "Speed before the relay.",
      weeklyRuns: { Sunday: run },
      datedRuns: { [date]: run },
    };
    expect(
      await failure("fitness_propose_plan", { requestId: key(), ...proposal }),
    ).toContain("records contract 6");
    await storeContractForTests(6);
    try {
      const result = await call(
        "fitness_propose_plan",
        { requestId: key(), ...proposal },
        proposed,
      );
      expect(await settingsOf(planner)).toEqual(before);
      await accept(planner, result.proposal.id);
      const saved = await settingsOf(planner);
      if (saved?.data.kind !== "settings")
        throw new Error("Expected settings.");
      expect(saved.data.routines).toEqual(before.data.routines);
      expect(saved.data.weeklyRuns?.Sunday).toEqual(run);
      expect(saved.data.dayPlans?.[date]?.run).toEqual(run);

      const next = today;
      const result2 = await call(
        "fitness_propose_plan",
        {
          requestId: key(),
          summary: "Another session.",
          datedRuns: { [next]: run },
        },
        proposed,
      );
      await saveRecord(planner, {
        operationId: key(),
        id: key(),
        revision: 0,
        data: { kind: "run", date: next, minutes: 5, distanceKm: 1, notes: "" },
      });
      await expect(accept(planner, result2.proposal.id)).rejects.toThrow(
        "started workout or recorded run",
      );
      const occupied = {
        requestId: key(),
        summary: "Another session.",
        datedRuns: { [next]: run },
      };
      const canRead = await connect(planner, { ...plan, read: true });
      const activityPreview = z.object({
        preview: z.object({
          valid: z.boolean(),
          checksActivity: z.boolean(),
          errors: z.array(z.object({ message: z.string() })),
        }),
      });
      const preview = await canRead.call(
        "fitness_propose_plan",
        { ...occupied, dryRun: true },
        activityPreview,
      );
      expect(preview.preview.valid).toBe(false);
      expect(preview.preview.errors[0]?.message).toContain(
        "started workout or recorded run",
      );
      expect(
        (
          await call(
            "fitness_propose_plan",
            { ...occupied, dryRun: true },
            activityPreview,
          )
        ).preview,
      ).toEqual({
        valid: true,
        checksActivity: false,
        errors: [],
      });
      expect(await canRead.failure("fitness_propose_plan", occupied)).toContain(
        "started workout or recorded run",
      );
      const hidden = await call(
        "fitness_propose_plan",
        { ...occupied, requestId: key() },
        proposed,
      );
      expect(hidden.proposal.status).toBe("pending");
      await expect(accept(planner, hidden.proposal.id)).rejects.toThrow(
        "started workout or recorded run",
      );
    } finally {
      await storeContractForTests(4);
    }
  },
);

test.skipIf(!configured)(
  "the connector proposes repeated runs and new lifting exercises alongside the existing plan",
  async () => {
    const { call, failure } = await connect(additive);
    const monday = mondayOf(addDays(today, 7));
    const tuesday = addDays(monday, 1);
    const friday = addDays(monday, 4);
    const run = {
      type: "run",
      run: {
        name: "Easy strides",
        steps: [{ name: "Jog", metric: "time", target: 600 }],
      },
    };
    const strength = {
      type: "strength",
      routine: {
        name: "Extra lifting",
        exercises: [{ id: "row", sets: 2, min: 10, max: 12 }],
      },
    };
    const input = {
      requestId: key(),
      summary: "Add runs and lifting to the existing week.",
      additionalSessions: {
        [monday]: [run, run],
        [tuesday]: [strength],
        [friday]: [run, strength],
      },
    };
    const capability = z.object({ additionalSessionsSaved: z.boolean() });
    await storeContractForTests(6);
    try {
      expect(await call("fitness_get_training_plan", {}, capability)).toEqual({
        additionalSessionsSaved: false,
      });
      expect(await failure("fitness_propose_plan", input)).toContain(
        "records contract 7",
      );
      await storeContractForTests(7);
      expect(await call("fitness_get_training_plan", {}, capability)).toEqual({
        additionalSessionsSaved: true,
      });
      const before = await settingsOf(additive);
      const result = await call("fitness_propose_plan", input, proposed);
      expect(await call("fitness_propose_plan", input, proposed)).toEqual(
        result,
      );
      expect(await settingsOf(additive)).toEqual(before);
      const pending = await pendingProposal(additive);
      if (!pending || before?.data.kind !== "settings")
        throw new Error("Expected a proposal and settings.");
      const [legacyRow] =
        await database()`SELECT plan FROM fitness_plan_proposals WHERE owner_id=${additive} AND id=${result.proposal.id}`;
      expect(legacyRow?.plan).toEqual({ summary: input.summary });
      expect(
        reviewPlan(before.data, { summary: input.summary }, today).ok,
      ).toBe(false);
      await expect(proposalServed(additive, 7)).rejects.toThrow(ReaderOutdated);
      await expect(
        decideProposal(
          additive,
          result.proposal.id,
          { status: "accepted", reviewedRevision: before.revision },
          7,
        ),
      ).rejects.toThrow(ReaderOutdated);
      expect(await settingsOf(additive)).toEqual(before);
      expect(
        (await proposalServed(additive, 7, proposalPageVersion)).proposal,
      ).toEqual(pending);
      const review = reviewPlan(before.data, pending.plan, today);
      if (!review.ok) throw new Error(JSON.stringify(review.errors));
      const added = proposalAdditions(review.settings, pending.plan);
      expect(
        added.find(({ date }) => date === tuesday)?.alongsideLabels,
      ).toEqual(["Easy run"]);
      const runs = proposalRunSchedule(
        before.data,
        pending.plan,
        today,
        review.settings,
      ).weeks.flatMap((week) => week.runs);
      expect(runs).toHaveLength(3);
      expect(new Set(runs.map(({ key }) => key)).size).toBe(3);
      expect(
        runs.every((run) => run.alongsideLabels?.length && !run.replacesLabel),
      ).toBe(true);

      await decideProposal(
        additive,
        result.proposal.id,
        { status: "accepted", reviewedRevision: before.revision },
        7,
        proposalPageVersion,
      );
      const after = await settingsOf(additive);
      expect(after?.data).toEqual(review.settings);
      if (after?.data.kind !== "settings")
        throw new Error("Expected settings.");
      expect(after.data.routines).toEqual(before.data.routines);
      expect(after.data.schedule).toEqual(before.data.schedule);
      expect(after.data.dayPlans).toEqual(before.data.dayPlans);
      expect(
        scheduledSessions(after.data, monday).map(({ type }) => type),
      ).toEqual(["strength", "run", "run"]);
      expect(
        scheduledSessions(after.data, tuesday).map(({ type }) => type),
      ).toEqual(["run", "strength"]);
      expect(
        scheduledSessions(after.data, friday).map(({ type }) => type),
      ).toEqual(["strength", "run", "strength"]);
      expect(after.data.extraSessions?.[tuesday]?.[0]).toMatchObject({
        type: "strength",
        routine: {
          name: "Extra lifting",
          exercises: [{ id: "row", name: "Supported one-arm row", sets: 2 }],
        },
      });
      const exported = z
        .object({ planProposals: z.array(planProposalRecordSchema) })
        .parse(await (await exportResponse(additive)).json());
      expect(exported.planProposals).toEqual([
        expect.objectContaining({ status: "accepted", plan: pending.plan }),
      ]);
    } finally {
      await storeContractForTests(4);
    }
  },
);

test.skipIf(!configured)(
  "a draft previews upcoming replacements and additions without saving",
  async () => {
    const date = mondayOf(addDays(today, 14));
    const run = {
      name: "Easy intervals",
      steps: [{ name: "Jog", metric: "time", target: 600 }],
    };
    const draft = {
      requestId: key(),
      summary: "Preview a run and an added strength session.",
      datedRuns: { [date]: run },
      additionalSessions: {
        [date]: [
          {
            type: "strength",
            routine: {
              name: "Extra lifting",
              exercises: [{ id: "row", sets: 2, min: 10, max: 12 }],
            },
          },
        ],
      },
    };
    const schema = z.object({
      preview: z.object({
        valid: z.boolean(),
        checksActivity: z.boolean(),
        errors: z.array(z.unknown()),
        datedSessions: z.array(z.record(z.string(), z.unknown())),
      }),
    });
    await storeContractForTests(7);
    try {
      const { call } = await connect(refused, { ...plan, read: true });
      const pending = await pendingProposal(refused);
      const before = await settingsOf(refused);
      const preview = await call(
        "fitness_propose_plan",
        { ...draft, dryRun: true },
        schema,
      );
      expect(preview.preview).toMatchObject({
        valid: true,
        checksActivity: true,
        errors: [],
        datedSessions: [
          { date, type: "run", run, replaces: { type: "strength" } },
          {
            date,
            type: "strength",
            alongside: ["Easy intervals"],
            routine: {
              name: "Extra lifting",
              exercises: [
                { id: "row", name: "Supported one-arm row", sets: 2 },
              ],
            },
          },
        ],
      });
      expect(await pendingProposal(refused)).toEqual(pending);
      expect(await settingsOf(refused)).toEqual(before);

      const saved = await call("fitness_propose_plan", draft, proposed);
      const byId = { id: saved.proposal.id };
      expect(await call("fitness_get_plan_proposal", byId, schema)).toEqual(
        preview,
      );
      const status = await call(
        "fitness_get_plan_proposal",
        { ...byId, includePreview: false },
        z.record(z.string(), z.unknown()),
      );
      expect(status).not.toHaveProperty("preview");

      const other = await connect(refused);
      expect(
        (await other.call("fitness_get_plan_proposal", byId, schema)).preview
          .checksActivity,
      ).toBe(false);
      const invalid = await call(
        "fitness_propose_plan",
        { dryRun: true, summary: "No sessions yet." },
        schema,
      );
      expect(invalid.preview.valid).toBe(false);
      expect(invalid.preview.errors).not.toHaveLength(0);
      expect((await pendingProposal(refused))?.id).toBe(saved.proposal.id);
      await decideProposal(refused, saved.proposal.id, {
        status: "accepted",
        reviewedRevision: before?.revision ?? 0,
      });
      const accepted = await call(
        "fitness_get_plan_proposal",
        byId,
        z.record(z.string(), z.unknown()),
      );
      expect(accepted.status).toBe("accepted");
      expect(accepted).not.toHaveProperty("preview");
    } finally {
      await storeContractForTests(4);
    }
  },
);

test.skipIf(!configured)(
  "plan previews respect workout history access and show only active weekly runs",
  async () => {
    const run: StructuredRun = {
      name: "Weekly easy run",
      steps: [{ name: "Jog", metric: "time", target: 600 }],
    };
    const previous = settings();
    const history = createWorkout(
      previous,
      {
        id: key(),
        name: "Completed workout",
        exercises: [
          customPrescription({ ...sledPush, name: "Historical-only exercise" }),
        ],
      },
      yesterday,
      false,
      [],
    );
    const previewShape = z.object({
      preview: z.object({
        valid: z.boolean(),
        checksActivity: z.boolean(),
        errors: z.array(z.object({ message: z.string() })),
        weekly: z
          .object({ runs: z.record(z.string(), z.unknown()) })
          .optional(),
      }),
    });
    await storeContractForTests(6);
    try {
      await saveRecord(previewOwner, {
        operationId: key(),
        id: settingsId,
        revision: 1,
        data: {
          ...previous,
          schedule: [
            "run",
            "rest",
            "strength",
            "run",
            "strength",
            "rest",
            "rest",
          ],
          weeklyRuns: { Monday: run, Thursday: run },
        },
      });
      await saveRecord(previewOwner, {
        operationId: key(),
        id: key(),
        revision: 0,
        data: {
          ...history,
          finishedAt: history.startedAt,
          exercises: history.exercises.map((exercise) => ({
            ...exercise,
            sets: exercise.sets.map((set) => ({ ...set, done: true })),
          })),
        },
      });

      const canPlan = await connect(previewOwner);
      const canRead = await connect(previewOwner, { ...plan, read: true });
      const dryRun = await canPlan.call(
        "fitness_propose_plan",
        { ...withCustom, dryRun: true },
        previewShape,
      );
      expect(dryRun.preview).toMatchObject({
        valid: true,
        checksActivity: false,
        errors: [],
      });
      expect(dryRun.preview.weekly?.runs).toEqual({ Thursday: run });
      const checked = await canRead.call(
        "fitness_propose_plan",
        { ...withCustom, dryRun: true },
        previewShape,
      );
      expect(checked.preview.valid).toBe(false);
      expect(checked.preview.errors[0]?.message).toContain(
        "Historical-only exercise",
      );

      const saved = await canPlan.call(
        "fitness_propose_plan",
        { ...withCustom, requestId: key() },
        proposed,
      );
      const id = { id: saved.proposal.id };
      expect(
        (await canPlan.call("fitness_get_plan_proposal", id, previewShape))
          .preview,
      ).toEqual(dryRun.preview);
      expect(
        (await canRead.call("fitness_get_plan_proposal", id, previewShape))
          .preview.valid,
      ).toBe(false);
      await expect(accept(previewOwner, id.id)).rejects.toThrow(
        "Historical-only exercise",
      );
    } finally {
      await storeContractForTests(4);
    }
  },
);
