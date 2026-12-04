import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  AgentError,
  addMeals,
  addSavedMeals,
  daySection,
  deleteEntries,
  getDay,
  getHistory,
  getPlanProposal,
  getProteinSummary,
  getTrends,
  getWeeklyTraining,
  getTrainingPlan,
  listExercises,
  listSchedule,
  listSavedMeals,
  logRun,
  logWeight,
  customExercisesSaved,
  planningProfileSaved,
  pageCursorLimit,
  proposePlan,
  reviewRuns,
  searchMeals,
  searchWorkouts,
  updateFoodTargets,
  updateRunCues,
  updateMeal,
  updateSavedMeal,
  undoLastAddition,
} from "./agent";
import { equipmentTypes, muscles } from "@bent/fitness-contracts/catalogue";
import {
  mealDetailsContract,
  multipleSessionsContract,
  nutrientInfo,
  nutritionProvenanceSchema,
  servingGramsSchema,
} from "@bent/fitness-contracts/domain";
import { planProposalSchema } from "@bent/fitness-contracts/proposal";
import { StoreRuleError } from "./store";
import {
  ContractAhead,
  ContractUnavailable,
  minimumAppContract,
} from "./contract";
import { mcpResource } from "./config";
import type { AgentAccess, AgentConnection } from "./auth";

const date = z.iso
  .date()
  .describe("Date as YYYY-MM-DD. Defaults to today in the account timezone.");
const range = {
  from: z.iso.date().optional().describe("First date to include, YYYY-MM-DD."),
  to: z.iso.date().optional().describe("Last date to include, YYYY-MM-DD."),
};
const page = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe("Maximum results, 1 to 50. Defaults to 10."),
  cursor: z
    .string()
    .min(1)
    .max(pageCursorLimit)
    .optional()
    .describe("nextCursor from the previous page with the same filters."),
};
const partialName = z.string().trim().min(1).max(160);
const id = z.string().uuid();
const revision = z
  .number()
  .int()
  .positive()
  .describe("The entry's current revision");
const requestId = z
  .string()
  .trim()
  .min(8)
  .max(128)
  .describe(
    "A new unique ID for this change, such as a UUID. Send the same ID only when retrying the same call.",
  );
const mealInput = {
  name: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .describe("What was eaten, e.g. 'Chicken burrito bowl'"),
  calories: z.number().nonnegative().max(10000).describe("Calories (kcal)"),
  protein: z.number().nonnegative().max(500).describe("Protein in grams"),
};
const grams = (label: string, max: number) =>
  z.number().nonnegative().max(max).describe(`${label} in grams`);
const mealNutrients = {
  carbs: grams("Carbohydrate", nutrientInfo.carbs.mealMax).optional(),
  fat: grams("Fat", nutrientInfo.fat.mealMax).optional(),
  fibre: grams("Fibre", nutrientInfo.fibre.mealMax).optional(),
};
const manualMeal = z.strictObject({
  ...mealInput,
  ...mealNutrients,
  nutrition: nutritionProvenanceSchema.optional(),
});
const loggedMealReference = z.strictObject({
  loggedMealId: id,
  revision: revision.optional(),
});
const savedMealReference = z
  .strictObject({
    savedMealId: id,
    revision: revision.optional(),
    grams: servingGramsSchema
      .optional()
      .describe("Grams eaten when the saved meal has a serving weight."),
    quantity: z
      .number()
      .positive()
      .optional()
      .describe("Number of saved servings. Defaults to one."),
    portion: z
      .strictObject({
        grams: z.number().positive(),
        servingGrams: z.number().positive(),
      })
      .optional()
      .describe(
        "Grams eaten and grams in the saved serving. Use this or quantity.",
      ),
  })
  .refine(
    ({ quantity, portion, grams }) =>
      [quantity, portion, grams].filter((value) => value !== undefined)
        .length <= 1,
    "Use one of quantity, portion or grams.",
  );
/** In an update, null removes a nutrient's value. */
const nutrientChanges = {
  carbs: mealNutrients.carbs.unwrap().nullable().optional(),
  fat: mealNutrients.fat.unwrap().nullable().optional(),
  fibre: mealNutrients.fibre.unwrap().nullable().optional(),
  nutrition: nutritionProvenanceSchema.nullable().optional(),
};
const tracking = (nutrient: keyof typeof nutrientInfo) => {
  const { label, target } = nutrientInfo[nutrient];
  return z
    .strictObject({
      track: z.boolean().describe(`Whether to track ${label.toLowerCase()}`),
      target: z
        .number()
        .min(target.min)
        .max(target.max)
        .nullable()
        .optional()
        .describe(
          `Daily target in grams, ${target.min} to ${target.max}, or null for no target. Omit to keep the current target. Leave out when track is false.`,
        ),
    })
    .optional();
};
const savedMealInput = {
  ...mealInput,
  ...mealNutrients,
  nutrition: nutritionProvenanceSchema.optional(),
  servingGrams: servingGramsSchema.optional(),
  name: mealInput.name.describe("Saved meal name, e.g. 'Usual breakfast'"),
};

const read = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
};
const add = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
};
const replace = { ...add, destructiveHint: true };
const schemaVersion = "1.3.0";

function reply(value: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
    structuredContent: value,
    _meta: { "fitness/schemaVersion": schemaVersion },
  };
}

/** Validation and record rule messages are safe to show; other errors are not. */
function failure(error: unknown): CallToolResult {
  const safe =
    error instanceof AgentError ||
    error instanceof StoreRuleError ||
    error instanceof ContractAhead ||
    error instanceof ContractUnavailable;
  if (!safe)
    console.error("fitness.mcp.tool_failed", {
      name: error instanceof Error ? error.name : typeof error,
    });
  return {
    isError: true,
    _meta: { "fitness/schemaVersion": schemaVersion },
    content: [
      {
        type: "text",
        text: safe
          ? error.message
          : "Fitness could not complete this request. Try again shortly.",
      },
    ],
  };
}

function run(task: () => Promise<Record<string, unknown>>) {
  return task().then(reply, failure);
}

/** Guidance for the tools and results this connection's grant includes. */
export function instructions(access: AgentAccess) {
  const lines = [
    "Fitness holds one person's food log, bodyweight, runs and strength training.",
    "Dates are YYYY-MM-DD in the account timezone; omit the date for today.",
  ];
  if (access.read && !access.write)
    lines.push(
      "This connection can read entries. Logging, editing and removing entries need write access.",
    );
  if (access.write)
    lines.push(
      access.read
        ? "When the user describes what they ate, use fitness_get_day with sections [food] to check what is logged and which nutrients they track. Use saved meal IDs for known meals and estimate nutrition for the rest. Call fitness_add_meals once with every item, then report the entries and the day's totals."
        : "When the user describes what they ate, estimate calories and protein for each item, and grams of carbs, fat or fibre when the user tracks them, call fitness_add_meals once with every item, then tell them what you logged.",
      access.read
        ? "When the user wants a meal kept for reuse, save it with fitness_add_saved_meals. Match the saved amount and include any known serving weight and nutrition source."
        : "When the user wants a meal kept for reuse, save it with fitness_add_saved_meals. This connection cannot see saved meals, so each call saves every distinct meal it lists. Save each meal once.",
      access.read
        ? "Before editing or removing a meal, use fitness_search_meals to find its ID and revision. For runs and weigh-ins, request the relevant section of fitness_get_day. Do not add a meal that is already logged for that day unless the user ate it again."
        : "Use IDs and revisions from this connection’s receipts to edit or remove entries it saved. Report weigh-ins as submitted and ask the user to confirm them in Fitness.",
      "Weights are stored in kilograms; pass the unit the user gave.",
    );
  if (access.targets)
    lines.push(
      "Use fitness_update_food_targets when the user wants to change their calorie or protein target, or start or stop tracking carbs, fat or fibre and set their daily targets.",
    );
  if (access.plan)
    lines.push(
      "To set up or change the user's training, ask about their goal, training experience, the days a week and minutes a session they have, the equipment they can use and any injuries or movements to avoid. Then call fitness_get_training_plan and filter fitness_list_exercises to their availableEquipment. Build a plan that fits their time and call fitness_propose_plan.",
      ...(customExercisesSaved()
        ? [
            "Use catalogue exercises wherever one fits, since they come with written steps and a tutorial video, and most with pictures. When none fits, write a custom exercise in the proposal's customExercises with clear setup, steps and what to watch for. The user sees it as written by you, with a link to search for a demonstration.",
          ]
        : []),
      "Use dryRun to check the sessions, replacements and warnings. After saving a proposal, send the review link. The plan changes when the user accepts it in Fitness.",
      "To add runs or strength exercises on specific dates and keep existing sessions, use additionalSessions in fitness_propose_plan and omit schedule and routines. Check additionalSessionsSaved in fitness_get_training_plan first.",
      "Use fitness_update_run_cues when the user wants Apple Watch to speak run cues or stay silent during runs. Check runCuesSaved in fitness_get_training_plan first.",
    );
  if (access.write || access.targets || access.plan)
    lines.push(
      "Give every change a new requestId. Reuse a requestId only to retry the same call after a failed connection.",
    );
  return lines.join(" ");
}

/** Registers the read tools and write tools the connection's grant allows. */
export function createFitnessMcpServer(owner: string, access: AgentConnection) {
  const server = new McpServer(
    { name: "bent-fitness", version: schemaVersion },
    {
      instructions: instructions(access),
    },
  );

  server.registerTool(
    "fitness_help",
    {
      title: "Fitness tool help",
      description: "Returns the tool schema version and usage guide.",
      inputSchema: {},
      annotations: read,
    },
    () =>
      run(async () => {
        const contract = await minimumAppContract();
        return {
          schemaVersion,
          mealDetailsSaved: contract >= mealDetailsContract,
          runLinksSaved: contract >= multipleSessionsContract,
          guide: new URL(
            "/llms.txt",
            mcpResource() ?? "https://fitness.bent.build",
          ).href,
          permissions: {
            read: access.read,
            write: access.write,
            targets: access.targets,
            plan: access.plan,
          },
        };
      }),
  );

  if (access.read) {
    server.registerTool(
      "fitness_get_day",
      {
        title: "Get a day",
        description:
          "Reads one day. Select sections or use food-summary for meal names and totals.",
        inputSchema: {
          date: date.optional(),
          view: z.literal("food-summary").optional(),
          sections: z
            .array(daySection)
            .min(1)
            .max(daySection.options.length)
            .optional(),
        },
        annotations: read,
      },
      (input) => run(() => getDay(owner, access, input)),
    );

    server.registerTool(
      "fitness_get_history",
      {
        title: "Get history",
        description:
          "Summarises each day in a date range of up to 62 days: calories, protein, each tracked nutrient, meal count, bodyweight, workouts and runs.",
        inputSchema: {
          from: z.iso.date().describe("First date, YYYY-MM-DD"),
          to: date.optional(),
        },
        annotations: read,
      },
      (input) => run(() => getHistory(owner, input)),
    );

    server.registerTool(
      "fitness_list_saved_meals",
      {
        title: "List saved meals",
        description:
          "Lists the user's saved meals with their IDs, revisions, calories, protein and any recorded carbs, fat and fibre. Use these values when the user mentions one of them.",
        inputSchema: {},
        annotations: read,
      },
      () => run(() => listSavedMeals(owner)),
    );

    server.registerTool(
      "fitness_search_meals",
      {
        title: "Search meals",
        description:
          "Search meal names. Use similar matching for saved meals, or date filters for logged meals.",
        inputSchema: z.strictObject({
          query: partialName,
          match: z
            .literal("similar")
            .optional()
            .describe("Find similar saved meal names."),
          source: z
            .enum(["logged", "saved"])
            .optional()
            .describe("Defaults to logged."),
          ...range,
          ...page,
        }),
        annotations: read,
      },
      (input) => run(() => searchMeals(owner, input)),
    );

    server.registerTool(
      "fitness_search_workouts",
      {
        title: "Search workouts",
        description:
          "Find completed strength workouts, newest date first. Filter by workout name or find sessions with completed sets for an exercise by its name, catalogue alias or ID. For the last time an exercise was performed, use limit 1 and includeSets true with an exercise filter.",
        inputSchema: z.strictObject({
          name: partialName.optional().describe("Partial workout name."),
          exercise: partialName
            .optional()
            .describe("Partial exercise name or catalogue alias."),
          exerciseId: partialName.optional().describe("Exact exercise ID."),
          includeSets: z
            .boolean()
            .optional()
            .describe(
              "Include sets for the matching exercises, with load in kg and values in reps or seconds.",
            ),
          ...range,
          ...page,
        }),
        annotations: read,
      },
      (input) => run(() => searchWorkouts(owner, input)),
    );

    server.registerTool(
      "fitness_list_schedule",
      {
        title: "List scheduled training",
        description:
          "Lists scheduled strength or run sessions, including dated changes and added sessions. Defaults to seven days starting today, up to 62 days per range. For the next run in the range, send type run, status planned and limit 1. Set a later end date if there are no matches. Session details require training plan access.",
        inputSchema: z.strictObject({
          ...range,
          type: z.enum(["strength", "run"]).optional(),
          status: z.enum(["planned", "done", "missed"]).optional(),
          includeDetails: z
            .boolean()
            .optional()
            .describe("Include the routine or structured run."),
          ...page,
        }),
        annotations: read,
      },
      (input) => run(() => listSchedule(owner, access, input)),
    );

    server.registerTool(
      "fitness_get_protein_summary",
      {
        title: "Summarise protein intake",
        description:
          "Counts days that met the current protein target and days with and without logged meals. Use for date ranges up to 62 days. An account without a target returns null for days at target.",
        inputSchema: z.strictObject({
          from: z.iso.date().describe("First date, YYYY-MM-DD."),
          to: date.optional(),
        }),
        annotations: read,
      },
      (input) => run(() => getProteinSummary(owner, input)),
    );
    server.registerTool(
      "fitness_get_trends",
      {
        title: "Get fitness trends",
        description:
          "Returns weekly weight, logged intake and completed training over two to four weeks.",
        inputSchema: {
          to: date.optional(),
          weeks: z.number().int().min(2).max(4).optional(),
        },
        annotations: read,
      },
      (input) => run(() => getTrends(owner, input)),
    );
    server.registerTool(
      "fitness_get_weekly_training",
      {
        title: "Get weekly training",
        description:
          "Counts planned and completed runs and strength sessions, up to four weeks.",
        inputSchema: {
          date: date.optional(),
          weeks: z.number().int().min(1).max(4).optional(),
        },
        annotations: read,
      },
      (input) => run(() => getWeeklyTraining(owner, input)),
    );
  }

  if (access.read && access.plan) {
    server.registerTool(
      "fitness_review_runs",
      {
        title: "Review weekly runs",
        description:
          "Compares matched runs with their pace targets and flags easy runs that were too fast.",
        inputSchema: { date: date.optional() },
        annotations: read,
      },
      (input) => run(() => reviewRuns(owner, input)),
    );
  }

  if (access.write) {
    server.registerTool(
      "fitness_undo_last_addition",
      {
        title: "Undo the last addition",
        description:
          "Removes this connection's latest batch of added meals, saved meals or a run if its entries are unchanged.",
        inputSchema: z.strictObject({ requestId }),
        annotations: { ...replace, idempotentHint: true },
      },
      (input) => run(() => undoLastAddition(owner, access, input)),
    );
    server.registerTool(
      "fitness_add_meals",
      {
        title: "Add meals",
        description:
          "Logs meals and returns new entries. Read access enables saved or logged meal references and updated totals. Use verbose for the full list.",
        inputSchema: z.strictObject({
          requestId,
          date: date.optional(),
          response: z.literal("compact").optional(),
          verbose: z.boolean().optional(),
          meals: z
            .array(
              access.read
                ? z.union([manualMeal, savedMealReference, loggedMealReference])
                : manualMeal,
            )
            .min(1)
            .max(30),
        }),
        annotations: add,
      },
      (input) => run(() => addMeals(owner, access, input)),
    );

    server.registerTool(
      "fitness_update_meal",
      {
        title: "Update a meal",
        description:
          "Changes a logged food entry's name, calories, protein, carbs, fat, fibre or date. Omitted fields keep their current values, and a null nutrient removes its value. Fails if the entry changed after it was read.",
        inputSchema: z.strictObject({
          requestId,
          id: id.describe("Meal ID"),
          revision,
          name: mealInput.name.optional(),
          calories: mealInput.calories.optional(),
          protein: mealInput.protein.optional(),
          ...nutrientChanges,
          date: z.iso.date().optional().describe("Move the entry to this date"),
        }),
        annotations: { ...replace, idempotentHint: true },
      },
      (input) => run(() => updateMeal(owner, access, input)),
    );

    server.registerTool(
      "fitness_delete_entries",
      {
        title: "Delete entries",
        description:
          "Removes meals, saved meals, runs or weigh-ins in a single change. Fails without removing anything if an entry changed after it was read. Strength workouts are managed in the app.",
        inputSchema: z.strictObject({
          requestId,
          entries: z
            .array(z.strictObject({ id, revision }))
            .min(1)
            .max(30)
            .describe("Entry IDs and their current revisions"),
        }),
        annotations: { ...replace, idempotentHint: true },
      },
      (input) => run(() => deleteEntries(owner, access, input)),
    );

    server.registerTool(
      "fitness_add_saved_meals",
      {
        title: "Add saved meals",
        description: access.read
          ? "Saves one or more meals with their calories, protein and nutrients, ready to log in one tap from the app's Food section. Skips a meal already saved with the same name, calories, protein and nutrients. To record food eaten on a day, use fitness_add_meals."
          : "Saves one or more meals with their calories, protein and nutrients, ready to log in one tap from the app's Food section. Saves each distinct meal in the request once. To record food eaten on a day, use fitness_add_meals.",
        inputSchema: z.strictObject({
          requestId,
          savedMeals: z.array(z.strictObject(savedMealInput)).min(1).max(30),
        }),
        annotations: add,
      },
      (input) => run(() => addSavedMeals(owner, access, input)),
    );

    server.registerTool(
      "fitness_update_saved_meal",
      {
        title: "Update a saved meal",
        description:
          "Changes a saved meal's name, calories, protein, carbs, fat or fibre. Omitted fields keep their current values, and a null nutrient removes its value. Meals already logged keep their values. Fails if the saved meal changed after it was read.",
        inputSchema: z.strictObject({
          requestId,
          id: id.describe("Saved meal ID"),
          revision,
          name: savedMealInput.name.optional(),
          servingGrams: servingGramsSchema.nullable().optional(),
          calories: mealInput.calories.optional(),
          protein: mealInput.protein.optional(),
          ...nutrientChanges,
        }),
        annotations: { ...replace, idempotentHint: true },
      },
      (input) => run(() => updateSavedMeal(owner, access, input)),
    );

    server.registerTool(
      "fitness_log_weight",
      {
        title: "Log bodyweight",
        description: access.read
          ? "Records bodyweight for a day, replacing that date’s value."
          : "Submits bodyweight for a day. Fitness keeps weigh-ins from other sources. Check Fitness to confirm a submission was saved.",
        inputSchema: z.strictObject({
          requestId,
          date: date.optional(),
          weight: z.number().positive(),
          unit: z
            .enum(["kg", "lb"])
            .optional()
            .describe("Defaults to the account's units"),
        }),
        annotations: { ...replace, idempotentHint: true },
      },
      (input) => run(() => logWeight(owner, access, input)),
    );

    server.registerTool(
      "fitness_log_run",
      {
        title: "Log a run",
        description:
          "Logs a completed run and can link it to a planned session.",
        inputSchema: z.strictObject({
          requestId,
          date: date.optional(),
          minutes: z.number().positive().max(1440),
          distanceKm: z.number().nonnegative().max(500),
          notes: z.string().max(2000).optional(),
          planSessionId: (access.read ? id : z.never())
            .optional()
            .describe(
              "A planned run's id from fitness_list_schedule on the same date. Linking needs runLinksSaved: true in fitness_help.",
            ),
        }),
        annotations: add,
      },
      (input) => run(() => logRun(owner, access, input)),
    );
  }

  if (access.targets) {
    server.registerTool(
      "fitness_update_food_targets",
      {
        title: "Update food targets",
        description:
          "Changes the daily calorie and protein targets, and which of carbs, fat and fibre the user tracks with their daily targets. Omitted values keep their current settings. Tracked nutrients show on the Food screen and in day totals.",
        inputSchema: z.strictObject({
          requestId,
          calories: z
            .number()
            .int()
            .min(800)
            .max(10000)
            .optional()
            .describe("Daily calorie target (kcal)"),
          protein: z
            .number()
            .min(20)
            .max(400)
            .optional()
            .describe("Daily protein target in grams"),
          nutrients: z
            .strictObject({
              carbs: tracking("carbs"),
              fat: tracking("fat"),
              fibre: tracking("fibre"),
            })
            .optional(),
        }),
        annotations: { ...replace, idempotentHint: true },
      },
      (input) => run(() => updateFoodTargets(owner, access, input)),
    );
  }

  if (access.plan) {
    server.registerTool(
      "fitness_list_exercises",
      {
        title: "List exercises",
        description:
          "Lists exercises and starting prescriptions. Filter by name, muscle or equipment.",
        inputSchema: {
          query: partialName
            .optional()
            .describe("Partial exercise name, alias or ID."),
          equipment: z
            .enum(equipmentTypes)
            .optional()
            .describe("An item the exercise must use."),
          availableEquipment: z
            .array(z.enum(equipmentTypes))
            .max(equipmentTypes.length)
            .optional()
            .describe(
              "Return only exercises this equipment can support. An empty list returns floor exercises.",
            ),
          muscle: z.enum(muscles).optional(),
          includeOptions: z
            .boolean()
            .optional()
            .describe(
              "Set false to return only exercises and omit equipment types and custom movement codes.",
            ),
        },
        annotations: read,
      },
      (input) => run(() => listExercises(input)),
    );

    server.registerTool(
      "fitness_get_training_plan",
      {
        title: "Get the training plan",
        description:
          "Returns the user's training plan, dated additions and any pending proposal. additionalSessionsSaved says whether fitness_propose_plan can add sessions alongside the existing plan. structuredRunsSaved, profileSaved and customExercisesSaved describe the other fields Fitness can save. runCues.speakOnWatch says whether Apple Watch speaks run cues, and runCuesSaved whether fitness_update_run_cues can change it.",
        inputSchema: {},
        annotations: read,
      },
      () => run(() => getTrainingPlan(owner)),
    );

    server.registerTool(
      "fitness_update_run_cues",
      {
        title: "Update run cues",
        description:
          "Sets whether Apple Watch speaks run cues when iPhone can't play them through headphones or other Bluetooth audio. With speakOnWatch false, Apple Watch taps without speaking, and iPhone speaks each cue through its current audio output while it is in reach. Needs runCuesSaved: true in fitness_get_training_plan.",
        inputSchema: {
          requestId,
          speakOnWatch: z
            .boolean()
            .describe(
              "true lets Apple Watch speak cues; false keeps Apple Watch silent",
            ),
        },
        annotations: { ...replace, idempotentHint: true },
      },
      (input) => run(() => updateRunCues(owner, access, input)),
    );

    // Strict, so a field this connection isn't offered fails the call
    // instead of being dropped. The planning profile and custom exercises
    // are offered once Fitness can save them.
    const proposalInput = planProposalSchema
      .extend({
        requestId: requestId.optional(),
        dryRun: z.boolean().optional(),
      })
      .strict()
      .omit({
        ...(planningProfileSaved() ? {} : { profile: true as const }),
        ...(customExercisesSaved() ? {} : { customExercises: true as const }),
      });
    server.registerTool(
      "fitness_propose_plan",
      {
        title: "Propose a training plan",
        description:
          "Draft a plan for the owner to accept. Use dryRun to check sessions and replacements without saving. To save, send a request ID. Use additionalSessions to add sessions alongside the plan and datedRuns to replace regular sessions on specific dates.",
        inputSchema: proposalInput,
        annotations: add,
      },
      (input) => run(() => proposePlan(owner, access, input)),
    );

    server.registerTool(
      "fitness_get_plan_proposal",
      {
        title: "Get a plan proposal",
        description:
          "Returns proposal status and previews pending sessions and conflicts. Set includePreview to false for status only.",
        inputSchema: {
          id: id.describe("Proposal ID"),
          includePreview: z.boolean().optional(),
        },
        annotations: read,
      },
      (input) => run(() => getPlanProposal(owner, access, input)),
    );

    server.registerPrompt(
      "set_up_training",
      {
        title: "Set up my training",
        description:
          "Interview me about my goals, time and equipment, then propose a training plan in Fitness.",
      },
      () => ({
        messages: [
          { role: "user", content: { type: "text", text: setUpTraining } },
        ],
      }),
    );
  }

  return server;
}

/** The interview the set_up_training prompt starts. */
export const setUpTraining = [
  "Help me set up my training in Fitness.",
  "First call fitness_get_training_plan to see my current plan. If plan is null, ask me to open Fitness, choose Set up my plan and tell you once it has saved, then call it again.",
  "Then ask me, one or two questions at a time:",
  "- what I want from training, such as strength, muscle, fitness or general health",
  "- how much training I've done before",
  "- how many days a week I can train and how long each session can be",
  "- what equipment I can use, including dumbbell weights",
  "- any injuries, conditions or movements to avoid",
  "For strength, call fitness_list_exercises with my availableEquipment and use catalogue exercises that suit my answers. If fitness_get_training_plan says customExercisesSaved and no catalogue exercise fits something I need, write a custom exercise for me. Use a movement code from customMovements when one fits, and tell me which exercises you wrote.",
  "For running, ask what I want to achieve and how I currently run. If structuredRunsSaved is true, propose named sessions with ordered time or distance steps and optional pace ranges. Omit strength routines when planning runs only.",
  "Check the plan with fitness_propose_plan and dryRun true. Show me the sessions and what they replace. When I'm happy with it, save the proposal with a request ID and give me the link to accept it in Fitness.",
].join("\n");
