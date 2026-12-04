import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  clerk,
  clerkSetup,
  setupClerkTestingToken,
} from "@clerk/testing/playwright";
import {
  ownerId,
  removeAccounts,
  testDatabase,
  withTestDatabase,
} from "./test-database";
import { z } from "zod";
import { settleWrites, trackWrites } from "./quiescence";

const email = "fitness-a+clerk_test@example.com";
const entrySchema = z.object({
  ref: z.string(),
  actions: z.array(z.string()).optional(),
  component: z.string(),
  label: z.string().optional(),
  offPage: z.boolean().optional(),
  confirm: z.string().optional(),
});
const actSchema = z.object({
  ok: z.boolean(),
  error: z.object({ step: z.number(), message: z.string() }).optional(),
});
type Tool = {
  execute: (
    input: object,
    options?: { signal?: AbortSignal },
  ) => Promise<unknown> | unknown;
};
declare global {
  interface Window {
    webmcpTools?: Map<string, Tool>;
    findTool?: (base: string) => Tool | undefined;
    staleTools?: Map<string, Tool | undefined>;
    firstSignedOutSnapshot?: Promise<unknown> | unknown;
    cancelled?: Promise<unknown> | unknown;
    cancel?: () => void;
  }
}

/** Stands in for a browser's WebMCP API, so the test calls the tools the app registers. */
async function installModelContext(page: Page) {
  await page.addInitScript(() => {
    const tools = new Map<string, Tool>();
    window.webmcpTools = tools;
    // The app suffixes each registration's names, like `snapshot_3f9c2a1b`.
    window.findTool = (base) =>
      [...tools].find(([name]) => name.startsWith(`${base}_`))?.[1];
    Object.defineProperty(document, "modelContext", {
      configurable: true,
      value: {
        registerTool: async (
          tool: Tool & { name: string },
          options?: { signal?: AbortSignal },
        ) => {
          tools.set(tool.name, tool);
          options?.signal?.addEventListener("abort", () => {
            if (tools.get(tool.name) === tool) tools.delete(tool.name);
          });
        },
        unregisterTool: async (name: string) => {
          tools.delete(name);
        },
      },
    });
  });
}
async function tool(page: Page, name: string, input: object = {}) {
  await expect
    .poll(() => page.evaluate((key) => !!window.findTool?.(key), name))
    .toBe(true);
  return page.evaluate(
    ([key, value]) => window.findTool?.(key)?.execute(value),
    [name, input] as const,
  );
}
function toolNames(page: Page) {
  return page.evaluate(() => [...(window.webmcpTools?.keys() ?? [])].sort());
}
async function snapshot(page: Page) {
  return z
    .array(entrySchema)
    .parse(await tool(page, "snapshot"))
    .filter((entry) => !entry.offPage && entry.component !== "more");
}
function act(page: Page, steps: object[]) {
  return tool(page, "act", { steps }).then((result) => actSchema.parse(result));
}

test.beforeAll(async () => {
  await clerkSetup({ publishableKey: process.env.VITE_CLERK_PUBLISHABLE_KEY });
});
test.beforeEach(async ({ page, context }) => {
  trackWrites(context);
  page.setDefaultTimeout(10000);
  // The configuration and marker checks run before any lookup or change.
  await (await testDatabase()).end();
  const response = await fetch(
    "https://api.clerk.com/v1/users?email_address=" + encodeURIComponent(email),
    { headers: { Authorization: `Bearer ${process.env.CLERK_SECRET_KEY}` } },
  );
  if (!response.ok) throw Error("Synthetic account lookup failed");
  const users = z
    .array(z.object({ id: z.string() }))
    .parse(await response.json());
  await removeAccounts(users.map((user) => user.id));
  await installModelContext(page);
  await setupClerkTestingToken({ page });
  await page.goto("/");
  await clerk.signIn({ page, emailAddress: email });
  await page.reload();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const setup = page.getByRole("button", { name: "Set up my plan" });
  if (await setup.isVisible()) await setup.click();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
});
test.afterEach(async ({ context }) => {
  await settleWrites(context);
});

test("an agent finds every control by name on each screen", async ({
  page,
}) => {
  const screens: [string, string[]][] = [
    ["/", ["Week", "Exercises", "Food", "Progress", "Settings"]],
    ["/guides", ["Goblet squat"]],
    [
      "/guides?exercise=squat",
      ["All exercises", "Report a problem with this illustration"],
    ],
    [
      "/food",
      [
        "Add food",
        "Meal or snack",
        "Save as a regular meal",
        "Calories toward the daily target",
      ],
    ],
    ["/progress", ["Sessions", "Bodyweight"]],
    ["/history", ["Overview"]],
    ["/body", ["Save weigh-in"]],
    ["/run", ["Save run"]],
    [
      "/settings",
      [
        "Save settings",
        "Export account data and photos",
        "Goal",
        "Display units",
        "Upload equipment photo",
      ],
    ],
    ["/schedule", ["Save settings"]],
  ];
  for (const [path, expected] of screens) {
    await page.goto(path);
    await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
    const entries = await snapshot(page);
    for (const entry of entries)
      expect(
        entry.label,
        `${path}: ${entry.component} ${entry.ref} has no name`,
      ).toBeTruthy();
    const labels = entries.map((entry) => entry.label ?? "");
    for (const label of expected)
      expect(
        labels.some((name) => name.startsWith(label)),
        `${path}: ${label} is missing from the snapshot`,
      ).toBe(true);
  }
});

test("an agent reads a chart's points and shows one to the person", async ({
  page,
}) => {
  await page.goto("/body");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  for (const [date, kg] of [
    ["2026-01-05", "70.25"],
    ["2026-01-06", "71.2"],
  ]) {
    await page.getByLabel("Date (weigh-in)", { exact: true }).fill(date);
    await page.getByLabel("Weight · kg", { exact: true }).fill(kg);
    await page.getByRole("button", { name: "Save weigh-in" }).click();
    await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  }
  const points = [
    "Mon 5 Jan 2026: Weigh-in 70.3 kg, Average of 1 70.3 kg.",
    "Tue 6 Jan 2026: Weigh-in 71.2 kg, Average of 2 70.7 kg, Since Mon 5 Jan +1.0 kg.",
  ];
  // The agent reads every weigh-in from the chart's items.
  const entries = z
    .array(z.record(z.string(), z.unknown()))
    .parse(await tool(page, "snapshot"));
  const chart = entries.find((entry) => entry.label === "Weigh-in chart");
  expect(chart).toMatchObject({
    component: "chart-scrubber",
    actions: ["select", "clear"],
    value: null,
    items: points.map((label, value) => ({ value: String(value), label })),
  });

  // Selecting one shows the person its card, as the arrow keys do.
  const card = page.locator("[data-slot=chart-frame] [data-slot=chart-card]");
  const slider = page.getByRole("slider", { name: "Weigh-in chart" });
  const shown = await act(page, [
    { ref: "Weigh-in chart", action: "select", args: ["Tue 6 Jan 2026"] },
  ]);
  expect(shown.ok, shown.error?.message).toBe(true);
  await expect(card).toContainText("Tue 6 Jan 2026");
  await expect(card).toContainText("71.2 kg");
  await expect(slider).toHaveAttribute("aria-valuetext", points[1] ?? "");
  const first = await act(page, [
    { ref: "Weigh-in chart", action: "select", args: [points[0]] },
  ]);
  expect(first.ok, first.error?.message).toBe(true);
  await expect(card).toContainText("Mon 5 Jan 2026");

  // A point the chart doesn't have fails with what it takes.
  const missing = await act(page, [
    { ref: "Weigh-in chart", action: "select", args: ["Wed 7 Jan 2026"] },
  ]);
  expect(missing.ok).toBe(false);
  expect(missing.error?.message).toContain(
    'Name a point by its index, from 0 to 1, or by its title, such as "Mon 5 Jan 2026".',
  );
  const cleared = await act(page, [{ ref: "Weigh-in chart", action: "clear" }]);
  expect(cleared.ok, cleared.error?.message).toBe(true);
  await expect(card).toHaveCount(0);
  await expect(slider).toHaveAttribute("aria-valuetext", "No point selected");

  // An agent's selection of the point under the mouse stays when the
  // mouse leaves the chart.
  const plotted = page.locator("[data-slot=weight-chart]");
  const box = await plotted.boundingBox();
  await plotted.hover({ position: { x: (box?.width ?? 2) - 2, y: 100 } });
  await expect(card).toContainText("Tue 6 Jan 2026");
  const hovered = await act(page, [
    { ref: "Weigh-in chart", action: "select", args: ["Tue 6 Jan 2026"] },
  ]);
  expect(hovered.ok, hovered.error?.message).toBe(true);
  await page.mouse.move(0, 0);
  await expect(card).toContainText("Tue 6 Jan 2026");

  // The selection follows its weigh-in when another tab adds an earlier
  // one, and clears when that weigh-in is removed.
  const tuesday = await act(page, [
    { ref: "Weigh-in chart", action: "select", args: ["Tue 6 Jan 2026"] },
  ]);
  expect(tuesday.ok, tuesday.error?.message).toBe(true);
  const other = await page.context().newPage();
  await setupClerkTestingToken({ page: other });
  await other.goto("/body");
  await expect(other.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await other.getByLabel("Date (weigh-in)", { exact: true }).fill("2026-01-04");
  await other.getByLabel("Weight · kg", { exact: true }).fill("70");
  await other.getByRole("button", { name: "Save weigh-in" }).click();
  await expect(other.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect(slider).toHaveAttribute("aria-valuemax", "3");
  await expect(slider).toHaveAttribute("aria-valuenow", "3");
  await expect(card).toContainText("Tue 6 Jan 2026");
  // Saving a new weight for that date updates what the slider reads.
  await other.getByLabel("Date (weigh-in)", { exact: true }).fill("2026-01-06");
  await other.getByLabel("Weight · kg", { exact: true }).fill("72");
  await other.getByRole("button", { name: "Save weigh-in" }).click();
  await expect(other.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect(card).toContainText("72.0 kg");
  await expect(slider).toHaveAttribute(
    "aria-valuetext",
    /^Tue 6 Jan 2026: Weigh-in 72\.0 kg,/,
  );
  await other.getByRole("button", { name: "All weigh-ins" }).click();
  await other
    .getByRole("button", { name: "Remove weigh-in Tue 6 Jan 2026" })
    .click();
  await other
    .getByRole("alertdialog")
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  await expect(other.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect(slider).toHaveAttribute("aria-valuemax", "2");
  await expect(card).toHaveCount(0);
  await expect(slider).toHaveAttribute("aria-valuetext", "No point selected");
  // Both tabs finish saving before the other one closes.
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await settleWrites(page.context());
  await other.close();

  // The day's totals read as meters toward their targets.
  await page.goto("/food");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const meters = z
    .array(z.record(z.string(), z.unknown()))
    .parse(await tool(page, "snapshot"))
    .filter((entry) => entry.component === "meter");
  expect(
    meters.map(({ label, value, max }) => ({ label, value, max })),
  ).toEqual([
    { label: "Calories toward the daily target", value: 0, max: 2400 },
    { label: "Protein toward the daily target", value: 0, max: 120 },
  ]);
  await expect(
    page.getByRole("meter", { name: "Calories toward the daily target" }),
  ).toHaveAttribute("aria-valuetext", "0 of 2400 kcal");
});

test("an agent reaches every control by its name, or its region and name", async ({
  page,
}) => {
  test.setTimeout(300000);
  // Records on the account, so lists and rows have controls of their own.
  await page.goto("/food");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page.getByLabel("Meal or snack").fill("Oats");
  await page.getByLabel("Calories · kcal").fill("350");
  await page.getByLabel("Protein · g", { exact: true }).fill("12");
  await page.getByLabel("Save as a regular meal").check();
  await page.getByRole("button", { name: "Add food", exact: true }).click();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page.goto("/body");
  await page.getByLabel("Weight · kg", { exact: true }).fill("70");
  await page.getByRole("button", { name: "Save weigh-in" }).click();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");

  // A name's words as the agent bridge compares them: folded, with
  // punctuation as spaces.
  const words = (text: string) =>
    ` ${text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()} `.replace(
      /[^\p{L}\p{N}]+/gu,
      " ",
    );
  // The control a step's name finds, from what an expect step reports.
  let said = "";
  const finds = async (ref: string) => {
    const { error } = await act(page, [
      { ref, action: "expect", args: ["not this value"] },
    ]);
    said = error?.message ?? "";
    return /\((c\d+)\) is [^]*, not "not this value"\.$/.exec(
      error?.message ?? "",
    )?.[1];
  };
  const inventory = z.array(
    z.object({
      ref: z.string(),
      component: z.string(),
      label: z.string().optional(),
      disabled: z.boolean().optional(),
      offPage: z.boolean().optional(),
      actions: z.array(z.string()).optional(),
    }),
  );
  const named = new Set<string>();
  // Every control the page holds, closed sections included, is named, and
  // each one a step can use now is reachable by its name, by its kind when
  // it's the only one, or by its region's name and its name. Controls behind an open sheet are disabled
  // for the agent, which can't use them until the sheet closes, and one
  // that left the page with nothing to do isn't there to name.
  const check = async (where: string) => {
    const listed = (input: object) =>
      tool(page, "query", { closed: true, ...input }).then((found) =>
        inventory.parse(found),
      );
    let entries = await listed({});
    // A long page lists 100 controls; each kind then lists its own.
    if (entries.some((entry) => entry.component === "more")) {
      const kinds = new Set([
        ...entries.map((entry) => entry.component),
        ...["button", "input", "number-input", "textarea", "checkbox"],
        ...["toggle", "select", "segmented-control", "combobox"],
        ...["collapsible", "dialog", "menu", "file-input", "meter"],
        ...["chart-scrubber", "page-region"],
      ]);
      kinds.delete("more");
      entries = [];
      for (const kind of kinds) entries.push(...(await listed({ kind })));
    }
    expect(entries.length, `${where}: lists no controls`).toBeGreaterThan(0);
    expect(
      entries.some((entry) => entry.component === "more"),
      `${where}: lists only some controls`,
    ).toBe(false);
    const regions = entries.filter(
      (entry) => entry.component === "page-region",
    );
    for (const entry of entries) {
      if (entry.component === "page-region") continue;
      const label = entry.label ?? "";
      expect(
        label,
        `${where}: ${entry.component} ${entry.ref} has no name`,
      ).not.toBe("");
      named.add(label);
      // A region's name holds no control's whole name, so it never makes
      // that control's own step ambiguous, as "Progress sections" would
      // for the Progress link.
      for (const region of regions)
        expect
          .soft(
            words(region.label ?? "").includes(words(label)),
            `${where}: region "${region.label}" holds the words of ${entry.component} "${label}"`,
          )
          .toBe(false);
      if (entry.disabled || (entry.offPage && !entry.actions?.length)) continue;
      if ((await finds(label)) === entry.ref) continue;
      const byName = said;
      // The page's only component of its kind, like "dialog" for an open
      // sheet, is named by its kind.
      let reached = (await finds(entry.component)) === entry.ref;
      for (const region of reached ? [] : regions)
        if ((await finds(`${region.label} > ${label}`)) === entry.ref) {
          reached = true;
          break;
        }
      expect
        .soft(
          reached,
          `${where}: no step name reaches ${entry.component} ${entry.ref} "${label}". By its name: ${byName}`,
        )
        .toBe(true);
    }
  };
  const settled = async (path: string) => {
    await page.goto(path);
    await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  };

  // Each day of this week, so rest days show the next session's link.
  await settled("/");
  const days = await page
    .getByRole("link", { name: /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d+ \w+ \d{4}/ })
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  expect(days).toHaveLength(7);
  // Where a strength session's plan is the next session's link.
  const plans: string[] = [];
  for (const day of days) {
    await settled(day ?? "/");
    await check(`week ${day}`);
    plans.push(
      ...(
        await page
          .getByRole("link", { name: /, next on / })
          .evaluateAll((links) =>
            links.map((link) => link.getAttribute("href")),
          )
      ).filter((href): href is string => !!href?.startsWith("/plan")),
    );
  }
  expect(
    [...named].some((label) => /, next on /.test(label)),
    "a rest day shows the next session's link",
  ).toBe(true);
  expect(
    plans.length,
    "a rest day's next session is a strength plan",
  ).toBeGreaterThan(0);
  // Sheets and the plan and workout screens behind the next session. Next
  // week always has days to move.
  await settled("/");
  await page.getByRole("link", { name: "Next week" }).click();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page.getByRole("button", { name: "Reorganise week" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await check("reorganise week sheet");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await settled(plans[0] ?? "/plan");
  await expect(page).toHaveURL(/\/plan\?/);
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect(
    page.getByRole("button", { name: /^How to do / }).first(),
  ).toBeVisible();
  await expect(page.getByLabel("Choose date")).toHaveCount(0);
  await check("plan");
  await page
    .getByRole("button", { name: /^How to do / })
    .first()
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await check("guide sheet");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .getByRole("button", {
      name: /^(Do this workout today|Start workout|Log workout for )/,
    })
    .first()
    .click();
  await expect(page).toHaveURL(/\/workout\?workoutId=/);
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect(
    page.getByRole("button", { name: "Finish workout", exact: true }),
  ).toBeVisible();
  await check("workout");
  for (const path of [
    "/guides",
    "/food",
    "/progress",
    "/history",
    "/body",
    "/run",
    "/settings",
    "/schedule",
  ]) {
    await settled(path);
    await check(path);
  }
  await settled("/guides?exercise=squat");
  await check("/guides?exercise=squat");
  await page
    .getByRole("button", { name: "Report a problem with this illustration" })
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await check("report sheet");

  // The examples the assistant guide gives.
  await settled("/food");
  const moved = await act(page, [
    { ref: "Main navigation > Week", action: "press" },
  ]);
  expect(moved.ok, moved.error?.message).toBe(true);
  await expect(page).toHaveURL(/\/(\?|$)/);
  await settled("/progress");
  const sessions = await act(page, [
    { ref: "Page sections > Sessions", action: "press" },
  ]);
  expect(sessions.ok, sessions.error?.message).toBe(true);
  await expect(page).toHaveURL(/\/history/);
  const settings = await act(page, [
    { ref: "App header > Settings", action: "press" },
  ]);
  expect(settings.ok, settings.error?.message).toBe(true);
  await expect(page).toHaveURL(/\/settings/);
  // The person chooses photos; an agent is told so.
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const photo = await act(page, [
    {
      ref: "Upload equipment photo",
      action: "addFiles",
      args: [{ name: "equipment.png", type: "image/png" }],
    },
  ]);
  expect(photo.ok).toBe(false);
  expect(photo.error?.message).toContain("Leave choosing a file to the person");
});

test("an agent moves between sections by pressing links", async ({ page }) => {
  const press = await act(page, [{ ref: "Food", action: "press" }]);
  expect(press.ok, press.error?.message).toBe(true);
  await expect(page).toHaveURL(/\/food$/);
  await expect(
    page.getByRole("link", { name: "Food", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  const settings = await act(page, [{ ref: "Settings", action: "press" }]);
  expect(settings.ok, settings.error?.message).toBe(true);
  await expect(page).toHaveURL(/\/settings$/);
});

async function addSavedMeal(page: Page, name: string) {
  await page.goto("/food");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page.getByLabel("Meal or snack").fill(name);
  await page.getByLabel("Calories · kcal").fill("350");
  await page.getByLabel("Protein · g", { exact: true }).fill("12");
  await page.getByLabel("Save as a regular meal").check();
  await page.getByRole("button", { name: "Add food", exact: true }).click();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
}

test("an agent's remove asks the person once, and their own question stays hidden", async ({
  page,
}) => {
  await addSavedMeal(page, "Oats");
  const label = "Remove saved meal 1: Oats";
  const remove = page.getByRole("button", { name: label, exact: true });
  // A person's press asks in the page, where the agent can't see or answer.
  await page.getByRole("button", { name: "Manage saved meals" }).click();
  await remove.click();
  const question = page.getByRole("alertdialog", { name: "Remove Oats?" });
  await expect(question).toContainText(
    "Food you already logged stays on its day.",
  );
  expect(
    (await snapshot(page)).some((entry) => entry.component === "alert-dialog"),
    "the person's question is hidden from the agent",
  ).toBe(false);
  await question.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(question).toBeHidden();
  await expect(remove).toBeVisible();
  // The agent closes and opens the list itself, then waits for the person.
  const toggled = await act(page, [
    { ref: "Manage saved meals", action: "setOpen", args: [false] },
    { ref: "Manage saved meals", action: "setOpen", args: [true] },
  ]);
  expect(toggled.ok, toggled.error?.message).toBe(true);
  const marked = (await snapshot(page)).find((entry) => entry.label === label);
  // The assistant reads the words alone, without the version they're bound to.
  expect(marked?.confirm).toBe("Removes the saved meal 1: Oats");
  const ask = page.getByRole("alertdialog", {
    name: "Allow your assistant to do this?",
  });
  const refused = act(page, [{ ref: marked?.ref ?? "", action: "press" }]);
  await ask.getByRole("button", { name: "Not now" }).click();
  expect((await refused).ok).toBe(false);
  await expect(remove).toBeVisible();
  const allowed = act(page, [{ ref: marked?.ref ?? "", action: "press" }]);
  await ask.getByRole("button", { name: "Allow" }).click();
  const result = await allowed;
  expect(result.ok, result.error?.message).toBe(true);
  // Allowing it once is enough: no second question opens.
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(remove).toHaveCount(0);
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
});

test("an agent sees a queued removal and the server's stale revision conflict", async ({
  page,
}) => {
  await addSavedMeal(page, "Stale removal oats");
  await page.getByRole("button", { name: "Manage saved meals" }).click();

  const owner = await ownerId(page);
  const updated = await withTestDatabase(async (sql, t) => {
    const meals = await sql<{ id: string }[]>`SELECT id FROM ${t.records}
      WHERE owner_id=${owner} AND deleted=false
        AND data->>'kind'='regular' AND data->>'name'='Stale removal oats'`;
    expect(meals).toHaveLength(1);
    const [meal] = meals;
    const changes = await sql<
      { id: string; revision: number }[]
    >`UPDATE ${t.records}
      SET revision=revision+1, data=jsonb_set(data, '{calories}', '400'::jsonb)
      WHERE owner_id=${owner} AND id=${meal.id}
      RETURNING id, revision`;
    expect(changes).toHaveLength(1);
    return changes[0];
  });

  // Hold the removal request until the tool reports the local queue.
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  const path = "**/_serverFn/**";
  await page.route(path, async (route) => {
    if (route.request().method() === "POST") await released;
    await route.continue();
  });
  try {
    const removal = tool(page, "act", {
      steps: [
        { ref: "Remove saved meal 1: Stale removal oats", action: "press" },
      ],
    });
    await page
      .getByRole("alertdialog", { name: "Allow your assistant to do this?" })
      .getByRole("button", { name: "Allow" })
      .click();
    expect(await removal).toMatchObject({
      ok: true,
      saveStatus: { status: "queued", pending: 1 },
    });
    expect(await tool(page, "query", { saveStatus: true })).toEqual({
      saveStatus: { status: "queued", pending: 1 },
    });
  } finally {
    release();
  }
  await expect
    .poll(() => tool(page, "query", { saveStatus: true }))
    .toEqual({ saveStatus: { status: "conflict", pending: 1 } });
  await page.unroute(path);

  const [saved] = await withTestDatabase(
    (sql, t) =>
      sql`SELECT revision, deleted FROM ${t.records}
        WHERE owner_id=${owner} AND id=${updated.id}`,
  );
  expect(saved).toMatchObject({ revision: updated.revision, deleted: false });
});

test("an assistant's question ends when the page changes", async ({ page }) => {
  // An in-app link, so Back stays in the app.
  await page.getByRole("link", { name: "Food", exact: true }).first().click();
  await expect(page).toHaveURL(/\/food$/);
  await page.getByLabel("Meal or snack").fill("Oats");
  await page.getByLabel("Calories · kcal").fill("350");
  await page.getByLabel("Protein · g", { exact: true }).fill("12");
  await page.getByRole("button", { name: "Add food", exact: true }).click();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const ask = page.getByRole("alertdialog", {
    name: "Allow your assistant to do this?",
  });
  const waiting = act(page, [{ ref: "Remove Oats", action: "press" }]);
  await expect(ask).toContainText("Removes 350 kcal, 12g protein: Oats from");
  // An approval for one day can't remove from another.
  await page.evaluate(() => history.back());
  await expect(ask).toBeHidden();
  expect((await waiting).ok).toBe(false);
});
test("an agent leaving unsaved settings waits for the person's answer", async ({
  page,
}) => {
  await page.goto("/settings");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page.getByLabel("Goal").fill("Synthetic changed goal");
  // The browser's own prompt holds the page until the person answers.
  page.once("dialog", (dialog) => void dialog.dismiss());
  const kept = await act(page, [
    { ref: "Food", action: "press" },
    { ref: "Goal", action: "expect", args: ["Synthetic changed goal"] },
    { ref: "Goal", action: "setValue", args: ["Not set"] },
  ]);
  expect(kept.ok).toBe(false);
  expect(kept.error?.message).toContain("keep their unsaved changes");
  // The call stops at the press the person stopped, whatever ran after it.
  expect(kept.error?.step).toBe(0);
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByLabel("Goal")).toHaveValue("Synthetic changed goal");
  page.once("dialog", (dialog) => void dialog.accept());
  const discarded = await act(page, [{ ref: "Food", action: "press" }]);
  expect(discarded.ok, discarded.error?.message).toBe(true);
  await expect(page).toHaveURL(/\/food$/);
});
test("the person's own question ends when the page changes", async ({
  page,
}) => {
  // In-app links, so Back and Forward stay in the app.
  await page.getByRole("link", { name: "Food", exact: true }).first().click();
  await expect(page).toHaveURL(/\/food$/);
  await page.getByLabel("Meal or snack").fill("Oats");
  await page.getByLabel("Calories · kcal").fill("350");
  await page.getByLabel("Protein · g", { exact: true }).fill("12");
  await page.getByRole("button", { name: "Add food", exact: true }).click();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const remove = page.getByRole("button", { name: "Remove Oats", exact: true });
  await remove.click();
  const question = page.getByRole("alertdialog", { name: "Remove Oats?" });
  await expect(question).toBeVisible();
  await page.evaluate(() => history.back());
  await expect(question).toBeHidden();
  await page.evaluate(() => history.forward());
  await expect(page).toHaveURL(/\/food$/);
  await expect(remove).toBeVisible();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});
test("an agent's export waits for the person to allow it", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const exportLabel = "Export account data and photos";
  const marked = (await snapshot(page)).find(
    (entry) => entry.label === exportLabel,
  );
  expect(marked?.confirm).toBe(
    "Downloads a copy of all your Fitness data and photos to this device",
  );
  const step = [{ ref: exportLabel, action: "press" }];
  const ask = page.getByRole("alertdialog", {
    name: "Allow your assistant to do this?",
  });

  const refused = act(page, step);
  await expect(ask).toBeVisible();
  await expect(ask).toContainText(
    "Downloads a copy of all your Fitness data and photos to this device",
  );
  expect(
    (await snapshot(page)).some((entry) => entry.label === "Allow"),
    "the confirmation is hidden from the agent",
  ).toBe(false);
  await ask.getByRole("button", { name: "Not now" }).click();
  expect((await refused).ok).toBe(false);
  await expect(ask).toBeHidden();

  const download = page.waitForEvent("download");
  const allowed = act(page, step);
  await ask.getByRole("button", { name: "Allow" }).click();
  expect((await allowed).ok).toBe(true);
  expect((await download).suggestedFilename()).toBe("fitness-export.json");
});

test("signing out ends the agent's access to the page", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto("/settings");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const ask = page.getByRole("alertdialog", {
    name: "Allow your assistant to do this?",
  });
  const waiting = tool(page, "act", {
    steps: [{ ref: "Export account data and photos", action: "press" }],
  });
  await expect(ask).toBeVisible();
  const queued = tool(page, "query", { text: "Sign in" });
  const earlier = await toolNames(page);
  await page.evaluate(() => {
    window.staleTools = new Map(
      ["act", "query", "snapshot"].map((base) => [
        base,
        window.findTool?.(base),
      ]),
    );
    const snapshot = window.findTool?.("snapshot");
    // Reads the earlier registration the moment the signed-out page appears.
    const watcher = new MutationObserver(() => {
      const signIn = [...document.querySelectorAll("button")].some(
        (button) => button.textContent === "Sign in",
      );
      if (!signIn) return;
      watcher.disconnect();
      window.firstSignedOutSnapshot = snapshot?.execute({});
    });
    watcher.observe(document.body, { childList: true, subtree: true });
  });
  await clerk.signOut({ page });
  expect(await waiting).toMatchObject({
    ok: false,
    appeared: [],
    values: {},
  });
  expect(await queued).toHaveProperty("error");
  await expect(ask).toBeHidden();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  expect(await page.evaluate(() => window.webmcpTools?.size)).toBe(0);
  expect(await page.evaluate(() => window.firstSignedOutSnapshot)).toEqual([]);

  const stale = (name: string, input: object) =>
    page.evaluate(
      ([key, value]) => window.staleTools?.get(key)?.execute(value),
      [name, input] as const,
    );
  expect(await stale("snapshot", {})).toEqual([]);
  expect(await stale("query", { text: "Sign in" })).toHaveProperty("error");
  const late = actSchema.parse(
    await stale("act", { steps: [{ ref: "Sign in", action: "press" }] }),
  );
  expect(late.ok, "a call made through the earlier registration").toBe(false);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(errors.filter((text) => text.includes("useInsertionEffect"))).toEqual(
    [],
  );

  // Signing in again registers tools under new names, so a handle that looks
  // a tool up by its earlier name can't reach them.
  await clerk.signIn({ page, emailAddress: email });
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect.poll(async () => (await toolNames(page)).length).toBe(3);
  const later = await toolNames(page);
  expect(later.filter((name) => earlier.includes(name))).toEqual([]);
});

test("each page load registers tools under names of its own", async ({
  page,
}) => {
  await expect.poll(async () => (await toolNames(page)).length).toBe(3);
  const first = await toolNames(page);
  for (const name of first)
    expect(name).toMatch(/^(act|query|snapshot)_[0-9a-f]{32}$/);
  await page.reload();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect.poll(async () => (await toolNames(page)).length).toBe(3);
  const second = await toolNames(page);
  expect(second.filter((name) => first.includes(name))).toEqual([]);
});

test("an agent's report from an illustration sheet waits for the person", async ({
  page,
}) => {
  await page.goto("/guides?exercise=squat");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page
    .getByRole("button", { name: "Report a problem with this illustration" })
    .click();
  const form = page.getByRole("dialog", { name: "Report a problem" });
  const ask = page.getByRole("alertdialog", {
    name: "Allow your assistant to do this?",
  });
  // A report that doesn't send fails the step with the form's reason.
  const unsent = act(page, [{ ref: "Send report", action: "press" }]);
  await ask.getByRole("button", { name: "Allow" }).click();
  const refused = await unsent;
  expect(refused.ok).toBe(false);
  expect(refused.error?.message).toContain("Choose what looks wrong.");
  await expect(form.getByRole("alert")).toHaveText("Choose what looks wrong.");

  await form.getByRole("radio", { name: "Equipment looks wrong" }).click();
  const sent = act(page, [{ ref: "Send report", action: "press" }]);
  await expect(ask).toContainText(
    "Sends a report about the Goblet squat illustration to the app owner",
  );
  await ask.getByRole("button", { name: "Allow" }).click();
  expect((await sent).ok).toBe(true);
  await expect(form.getByRole("status")).toContainText("Report sent");
});

test("an agent's marked step is refused while a native modal is open", async ({
  page,
}) => {
  await page.goto("/settings");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page.evaluate(() => {
    const modal = document.createElement("dialog");
    modal.textContent = "Another sheet";
    document.body.append(modal);
    modal.showModal();
  });
  const result = await act(page, [
    { ref: "Export account data and photos", action: "press" },
  ]);
  expect(result.ok).toBe(false);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});

test("a cancelled agent call closes its question", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect
    .poll(() => page.evaluate(() => window.webmcpTools?.size))
    .toBe(3);
  await page.evaluate(() => {
    const controller = new AbortController();
    window.cancel = () => controller.abort();
    window.cancelled = window
      .findTool?.("act")
      ?.execute(
        { steps: [{ ref: "Export account data and photos", action: "press" }] },
        { signal: controller.signal },
      );
  });
  const ask = page.getByRole("alertdialog", {
    name: "Allow your assistant to do this?",
  });
  await expect(ask).toBeVisible();
  await page.evaluate(() => window.cancel?.());
  await expect(ask).toBeHidden();
  expect(actSchema.parse(await page.evaluate(() => window.cancelled)).ok).toBe(
    false,
  );
});

test("an agent step with fields it doesn't take is refused", async ({
  page,
}) => {
  const result = await act(page, [
    { ref: "Food", action: "press" },
    { ref: "Food", action: "press", value: "Food" },
  ]);
  expect(result.ok).toBe(false);
  expect(result.error?.step).toBe(1);
  expect(result.error?.message).toContain("put values in args");
  await expect(page).toHaveURL(/\/$/);
  expect(await tool(page, "query", { name: "Food" })).toEqual({
    error: expect.stringContaining("A query takes text"),
  });
});

test("the account opens without WebMCP or AbortSignal.any", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    Reflect.deleteProperty(document, "modelContext");
    Reflect.deleteProperty(AbortSignal, "any");
  });
  await page.reload();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect(
    page.getByRole("heading", { level: 1, name: "Your week" }),
  ).toBeVisible();
  expect(await page.evaluate(() => "any" in AbortSignal)).toBe(false);
  expect(errors).toEqual([]);
});

test("a cancelled agent call reports the steps it finished", async ({
  page,
}) => {
  await page.goto("/settings");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect.poll(async () => (await toolNames(page)).length).toBe(3);
  const equipment = page.getByRole("button", { name: /^Remove equipment/ });
  const before = await equipment.count();
  await page.evaluate(() => {
    const controller = new AbortController();
    window.cancel = () => controller.abort();
    window.cancelled = window.findTool?.("act")?.execute(
      {
        steps: [
          { ref: "Add equipment", action: "press" },
          { ref: "Export account data and photos", action: "press" },
        ],
      },
      { signal: controller.signal },
    );
  });
  const ask = page.getByRole("alertdialog", {
    name: "Allow your assistant to do this?",
  });
  await expect(ask).toBeVisible();
  await page.evaluate(() => window.cancel?.());
  await expect(ask).toBeHidden();
  const result = z
    .object({
      ok: z.boolean(),
      steps: z.array(z.unknown()),
      error: z.object({ step: z.number() }).optional(),
    })
    .parse(await page.evaluate(() => window.cancelled));
  expect(result.ok).toBe(false);
  expect(result.error?.step).toBe(1);
  expect(result.steps).toHaveLength(1);
  await expect(equipment).toHaveCount(before + 1);
});

test("tool names stay distinct when ids share a prefix", async ({ page }) => {
  await page.addInitScript(() => {
    const random = crypto.randomUUID.bind(crypto);
    // Every id this page makes starts the same way, as two can by chance.
    Object.defineProperty(crypto, "randomUUID", {
      configurable: true,
      value: () => `aaaaaaaa${random().slice(8)}`,
    });
  });
  await page.reload();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect.poll(async () => (await toolNames(page)).length).toBe(3);
  const first = await toolNames(page);
  await page.reload();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect.poll(async () => (await toolNames(page)).length).toBe(3);
  const second = await toolNames(page);
  expect(second.filter((name) => first.includes(name))).toEqual([]);
});

test("an agent tells saved meals with the same name apart", async ({
  page,
}) => {
  await page.goto("/food");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  for (const protein of ["12.1", "12.4"]) {
    await page.getByLabel("Meal or snack").fill("Oats");
    await page.getByLabel("Calories · kcal").fill("350");
    await page.getByLabel("Protein · g", { exact: true }).fill(protein);
    await page.getByLabel("Save as a regular meal").check();
    await page.getByRole("button", { name: "Add food", exact: true }).click();
    await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  }
  const quickAdds = (await snapshot(page)).filter((entry) =>
    /^Add saved meal \d+: Oats to /.test(entry.label ?? ""),
  );
  expect(quickAdds.map((entry) => entry.label?.split(", ").at(-1))).toEqual([
    "12.1g protein",
    "12.4g protein",
  ]);
  const richer = quickAdds.find((entry) =>
    entry.label?.endsWith("12.4g protein"),
  );
  const result = await act(page, [{ ref: richer?.ref ?? "", action: "press" }]);
  expect(result.ok, result.error?.message).toBe(true);
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const meals = z
    .object({ records: z.array(z.object({ data: z.looseObject({}) })) })
    .parse(await (await page.request.get("/api/export")).json())
    .records.map((record) => record.data)
    .filter((data) => data.kind === "meal" && data.name === "Oats");
  expect(meals.filter((data) => data.protein === 12.4)).toHaveLength(2);
  expect(meals.filter((data) => data.protein === 12.1)).toHaveLength(1);
});

test("an agent fills in and submits the food form", async ({ page }) => {
  await page.goto("/food");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const result = await act(page, [
    { ref: "Meal or snack", action: "setValue", args: ["Agent porridge"] },
    { ref: "Calories · kcal", action: "setValue", args: ["320"] },
    { ref: "Protein · g", action: "setValue", args: ["11"] },
    { ref: "Save as a regular meal", action: "setChecked", args: [true] },
    { ref: "Add food", action: "press" },
  ]);
  expect(result.ok, result.error?.message).toBe(true);
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect(
    page.locator("[data-slot=page] > [data-slot=entries] [data-slot=list-row]"),
  ).toContainText("Agent porridge");
  await expect(
    page.getByRole("button", { name: /^Add saved meal \d+: Agent porridge/ }),
  ).toHaveCount(1);
});

test("an agent changes settings and saves them", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const result = await act(page, [
    { ref: "Goal", action: "setValue", args: ["Agent-set goal"] },
    { ref: "Display units", action: "setValue", args: ["Pounds"] },
    { ref: "Save settings", action: "press" },
  ]);
  expect(result.ok, result.error?.message).toBe(true);
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page.reload();
  await expect(page.getByLabel("Goal", { exact: true })).toHaveValue(
    "Agent-set goal",
  );
  await expect(
    page
      .getByRole("radiogroup", { name: "Display units" })
      .getByRole("radio", { name: "Pounds" }),
  ).toHaveAttribute("aria-checked", "true");
});

test("an agent edits a routine by its exercises' names and adds one", async ({
  page,
}) => {
  await page.goto("/schedule");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  for (const summary of await page
    .locator(
      "[data-slot=routine-editor] > .bent-disclosure > .bent-disclosure-trigger",
    )
    .all())
    await summary.click();
  const names = (await snapshot(page)).map((entry) => entry.label ?? "");
  const sets = names.filter((name) => name.startsWith("Sets ("));
  expect(sets.length).toBeGreaterThan(6);
  expect(new Set(sets).size).toBe(sets.length);
  const routine = names.find((name) =>
    /^Routine name \(routine 1\)$/.test(name),
  );
  expect(routine).toBeTruthy();
  const squat = sets.find((name) =>
    /^Sets \(\d+\. Goblet squat, .*routine 1\)$/.test(name),
  );
  const add = names.find((name) =>
    /^Add an exercise \(.*routine 1\)$/.test(name),
  );
  const result = await act(page, [
    { ref: squat ?? "", action: "setValue", args: ["4"] },
    { ref: add ?? "", action: "press", args: ["Hammer curl"] },
    { ref: "Save settings", action: "press" },
  ]);
  expect(result.ok, result.error?.message).toBe(true);
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const first = page.locator("[data-slot=routine-editor]").first();
  await expect(first.locator("legend").last()).toContainText("Hammer curl");
  await expect(first.getByLabel(/^Sets \(\d+\. Goblet squat/)).toHaveValue("4");
});

test("an agent can't enter a date or number the field doesn't take", async ({
  page,
}) => {
  await page.goto("/body");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  for (const [ref, value] of [
    ["Date", "06/01/2026"],
    ["Weight", "abc"],
  ]) {
    const result = await act(page, [
      { ref, action: "setValue", args: [value] },
    ]);
    expect(result.ok, `${ref} took ${value}`).toBe(false);
  }
  await page.goto("/food?date=2026-11-20");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const refused = await act(page, [
    { ref: "Choose date", action: "setValue", args: ["2026-02-30"] },
  ]);
  expect(refused.ok).toBe(false);
  await expect(page).toHaveURL(/date=2026-11-20/);
  await page.goto("/settings");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const long = await act(page, [
    { ref: "Goal", action: "setValue", args: ["x".repeat(161)] },
  ]);
  expect(long.ok).toBe(false);
  for (const value of ["   ", "Updated\nGoal"]) {
    const result = await act(page, [
      { ref: "Goal", action: "setValue", args: [value] },
    ]);
    expect(result.ok, JSON.stringify(value)).toBe(false);
  }
  await expect(page.getByLabel("Goal", { exact: true })).toHaveValue(
    "Build strength consistently",
  );
  const zone = await act(page, [
    { ref: "Timezone", action: "setValue", args: ["Mars/Olympus"] },
  ]);
  expect(zone.ok).toBe(false);
  const sizes = await act(page, [
    { ref: "Dumbbell sizes", action: "setValue", args: ["wat"] },
  ]);
  expect(sizes.ok).toBe(false);
});

test("an agent sees why settings didn't save", async ({ page }) => {
  await page.goto("/schedule");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page
    .locator(
      "[data-slot=routine-editor] > .bent-disclosure > .bent-disclosure-trigger",
    )
    .first()
    .click();
  const minimum = (await snapshot(page)).find((entry) =>
    /^Minimum \(1\. Goblet squat/.test(entry.label ?? ""),
  );
  const range = await act(page, [
    { ref: minimum?.ref ?? "", action: "setValue", args: ["600"] },
    { ref: "Save settings", action: "press" },
  ]);
  expect(range.ok).toBe(false);
  expect(range.error?.step).toBe(1);
  expect(range.error?.message).toContain("no larger than the maximum");

  // A reason with no field on the page still reaches the agent.
  await page.reload();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const many = await act(page, [
    ...Array.from({ length: 7 }, () => ({
      ref: "Add routine",
      action: "press",
    })),
    { ref: "Save settings", action: "press" },
  ]);
  expect(many.ok).toBe(false);
  expect(many.error?.message).toMatch(/8 routines/);
});

test("people's saves still check the form's own rules", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const protein = page.getByLabel(/^Daily protein/);
  const saved = await protein.inputValue();
  const status = page.locator("[data-slot=save-settings] [role=status]");
  await protein.fill("120.5");
  await expect(status).toHaveText("Unsaved settings");
  await page
    .getByRole("button", { name: "Save settings", exact: true })
    .click();
  await protein.press("Enter");
  await expect(status).toHaveText("Unsaved settings");
  await page.reload();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect(protein).toHaveValue(saved);

  // An agent that saves over a person's invalid value hears which field and why.
  await page.goto("/schedule");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page
    .locator(
      "[data-slot=routine-editor] > .bent-disclosure > .bent-disclosure-trigger",
    )
    .first()
    .click();
  await page
    .getByLabel(/^Sets \(1\. /)
    .first()
    .fill("9");
  const result = await act(page, [{ ref: "Save settings", action: "press" }]);
  expect(result.ok).toBe(false);
  expect(result.error?.message).toMatch(/Sets \(1\. .*: \S/);
});

test("an agent learns the equipment limit", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const existing = await page
    .getByRole("button", { name: /^Remove equipment/ })
    .count();
  const result = await act(page, [
    ...Array.from({ length: 41 - existing }, () => ({
      ref: "Add equipment",
      action: "press",
    })),
    { ref: "Save settings", action: "press" },
  ]);
  expect(result.ok).toBe(false);
  expect(result.error?.message).toContain("Keep up to 40 equipment items.");
});

async function startPastWorkout(page: Page) {
  await page.goto("/schedule");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page.getByLabel("Plan start date").fill("2026-01-05");
  await page
    .getByRole("button", { name: "Save settings", exact: true })
    .click();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page.goto("/?date=2026-01-05");
  await page
    .getByRole("link", { name: "View workout plan", exact: true })
    .click();
  await page
    .getByRole("button", {
      name: "Log workout for Mon 5 Jan 2026",
      exact: true,
    })
    .click();
  await expect(page).toHaveURL(/\/workout\?workoutId=/);
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
}

test("an agent sees why an incomplete or stale correction cannot save", async ({
  page,
}) => {
  await startPastWorkout(page);
  const incomplete = page.getByRole("button", { name: / set \d+ complete$/ });
  while ((await incomplete.count()) > 0) await incomplete.first().click();
  await page
    .getByRole("button", { name: "Finish workout", exact: true })
    .click();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page
    .getByRole("button", { name: "Correct Strength A on Mon 5 Jan 2026" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Correct Strength A" }),
  ).toBeVisible();

  const reason = "Reason for correction";
  for (const step of [
    { ref: reason, action: "clear" },
    { ref: reason, action: "setValue", args: ["   "] },
    { ref: "Save correction", action: "press" },
  ]) {
    const result = await act(page, [step]);
    expect(result.ok).toBe(false);
    expect(result.error?.message).toContain(
      "Enter a short reason for the correction.",
    );
  }
  await expect(page.getByLabel(reason)).toHaveValue("");
  await expect(
    page.getByText("Enter a short reason for the correction."),
  ).toBeVisible();

  const other = await page.context().newPage();
  try {
    await setupClerkTestingToken({ page: other });
    await other.goto("/history?date=2026-01-05");
    await expect(other.locator("[data-slot=sync-state]")).toHaveText("Saved");
    await other
      .getByRole("button", { name: "Correct Strength A on Mon 5 Jan 2026" })
      .click();
    await other.getByLabel(reason).fill("Saved from the other tab");
    await other.getByRole("button", { name: "Save correction" }).click();
    await expect(other.locator("[data-slot=sync-state]")).toHaveText("Saved");
    await expect(page.locator("[data-slot=edit-conflict]")).toContainText(
      "Saved from the other tab",
    );
    await expect(
      page.getByRole("button", { name: "Save correction" }),
    ).toBeDisabled();
    const result = await act(page, [
      { ref: "Save correction", action: "press" },
    ]);
    expect(result.ok).toBe(false);
    expect(result.error?.message).toContain(
      "This correction changed. Review the saved version before continuing.",
    );
  } finally {
    await other.close();
  }
});

test("an agent records a set and notes on the workout screen", async ({
  page,
}) => {
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  await startPastWorkout(page);

  const entries = await snapshot(page);
  const ref = (match: (label: string) => boolean) =>
    entries.find((entry) => match(entry.label ?? ""))?.ref ?? "";
  const named = (label: string) => ref((entry) => entry === label);
  const done = entries.find(
    (entry) => entry.label === "Goblet squat set 1 complete",
  );
  expect(done?.actions).toEqual(["setPressed"]);
  const status = page.locator("[data-slot=sync-state]");
  // An agent never leaves the set, so each value saves as it's entered.
  const numbers = await act(page, [
    {
      ref: ref((label) => label.startsWith("Goblet squat set 1 weight")),
      action: "setValue",
      args: ["12.5"],
    },
    { ref: named("Goblet squat set 1 reps"), action: "setValue", args: ["10"] },
  ]);
  expect(numbers.ok, numbers.error?.message).toBe(true);
  await expect(status).toHaveText("Saved");
  const result = await act(page, [
    {
      ref: named("Controlled (Goblet squat set 1)"),
      action: "setChecked",
      args: [true],
    },
    {
      ref: done?.ref ?? "",
      action: "setPressed",
      args: [true],
    },
    { ref: named("Session notes"), action: "setValue", args: ["Felt strong"] },
  ]);
  expect(result.ok, result.error?.message).toBe(true);
  await expect(status).toHaveText("Saved");
  await page.reload();
  await expect(status).toHaveText("Saved");
  await expect(page.getByLabel(/^Goblet squat set 1 weight/)).toHaveValue(
    "12.5",
  );
  await expect(
    page.getByLabel("Goblet squat set 1 reps", { exact: true }),
  ).toHaveValue("10");
  await expect(
    page.getByRole("checkbox", { name: "Controlled (Goblet squat set 1)" }),
  ).toBeChecked();
  await expect(
    page.getByRole("button", {
      name: "Goblet squat set 1 completed",
      exact: true,
      pressed: true,
    }),
  ).toBeVisible();
  await expect(page.getByLabel("Session notes")).toHaveValue("Felt strong");
  // A value the person typed in the same set stays on the device.
  const weight = page.getByLabel(/^Goblet squat set 2 weight/);
  await weight.fill("7");
  await expect(status).toHaveText("Unsaved input on device");
  const again = await snapshot(page);
  const reps = again.find(
    (entry) => entry.label === "Goblet squat set 2 reps",
  )?.ref;
  const load = again.find((entry) =>
    (entry.label ?? "").startsWith("Goblet squat set 2 weight"),
  )?.ref;
  const notes = again.find((entry) => entry.label === "Session notes")?.ref;
  const saved = await act(page, [
    { ref: reps ?? "", action: "setValue", args: ["9"] },
  ]);
  expect(saved.ok, saved.error?.message).toBe(true);
  await expect(status).toHaveText("Unsaved input on device");
  await expect(weight).toHaveValue("7");
  // Ticking a box in the set leaves the person's typing unsaved too.
  const box = await act(page, [
    {
      ref:
        again.find((entry) => entry.label === "Controlled (Goblet squat set 2)")
          ?.ref ?? "",
      action: "setChecked",
      args: [false],
    },
  ]);
  expect(box.ok, box.error?.message).toBe(true);
  await expect(
    page.getByRole("checkbox", { name: "Controlled (Goblet squat set 2)" }),
  ).not.toBeChecked();
  await expect(status).toHaveText("Unsaved input on device");
  await expect(weight).toHaveValue("7");
  // The agent learns that a value it repeats is the person's, not saved yet.
  const same = await act(page, [
    { ref: load ?? "", action: "setValue", args: ["7"] },
  ]);
  expect(same.error?.message).toContain("not saved yet");
  await page.locator("h1").click();
  await expect(status).toHaveText("Saved");
  // Values the field wouldn't show as written are refused.
  for (const [target, value] of [
    [reps, "8.5"],
    [reps, "09"],
    [reps, ["9"]],
    [load, "8.001"],
    [load, "7.50"],
    [notes, true],
  ] as const) {
    const refused = await act(page, [
      { ref: target ?? "", action: "setValue", args: [value] },
    ]);
    expect(refused.ok).toBe(false);
  }
  // A set value can't be cleared, even when the person already emptied it.
  const repsField = page.getByLabel("Goblet squat set 2 reps", { exact: true });
  for (const shown of ["9", ""]) {
    if (!shown) await repsField.fill("");
    for (const step of [
      { action: "clear" },
      { action: "setValue", args: [""] },
    ]) {
      const cleared = await act(page, [{ ref: reps ?? "", ...step }]);
      expect(cleared.error?.message).toContain("takes a number from 0");
    }
  }
  await repsField.fill("9");
  await page.locator("h1").click();
  await expect(status).toHaveText("Saved");
  const unsure = await act(page, [
    {
      ref:
        again.find((entry) => entry.label === "Controlled (Goblet squat set 1)")
          ?.ref ?? "",
      action: "setChecked",
      args: ["indeterminate"],
    },
  ]);
  expect(unsure.ok).toBe(false);
  await expect(
    page.getByRole("checkbox", { name: "Controlled (Goblet squat set 1)" }),
  ).toBeChecked();
  // The agent opens Rest controls itself; the rest length takes one choice.
  const opened = await act(page, [
    { ref: "Rest controls", action: "setOpen", args: [true] },
  ]);
  expect(opened.ok, opened.error?.message).toBe(true);
  const rest = (await snapshot(page)).find(
    (entry) => entry.label === "Rest length",
  )?.ref;
  // Choosing opens the list, which moves focus out of the set the person is
  // typing in. That isn't the person leaving it, so their reps stay unsaved.
  await repsField.fill("10");
  await expect(status).toHaveText("Unsaved input on device");
  const both = await act(page, [
    { ref: rest ?? "", action: "setValue", args: [["30", "60"]] },
  ]);
  expect(both.ok).toBe(false);
  const one = await act(page, [
    { ref: rest ?? "", action: "setValue", args: ["30"] },
  ]);
  expect(one.ok, one.error?.message).toBe(true);
  for (const step of [
    { action: "clear" },
    { action: "setValue", args: [""] },
  ]) {
    const none = await act(page, [{ ref: rest ?? "", ...step }]);
    expect(none.error?.message).toContain("needs a choice");
  }
  await expect(status).toHaveText("Unsaved input on device");
  await expect(repsField).toHaveValue("10");
  await page.locator("h1").click();
  await expect(status).toHaveText("Saved");
  await expect(
    page.getByRole("button", { name: "Start new 0:30 rest", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Session notes")).toHaveValue("Felt strong");
  // Clearing notes the person already emptied waits for them to leave it.
  await page.getByLabel("Session notes").fill("");
  await expect(status).toHaveText("Unsaved input on device");
  const emptied = await act(page, [{ ref: notes ?? "", action: "clear" }]);
  expect(emptied.error?.message).toContain("not saved yet");
  await page.locator("h1").click();
  await expect(status).toHaveText("Saved");
  await page.reload();
  await expect(page.getByLabel("Session notes")).toHaveValue("");
  await expect(repsField).toHaveValue("10");
  await expect(weight).toHaveValue("7");
  // Finishing fails with the reason when a typed value can't save.
  const skips = (await snapshot(page)).filter((entry) =>
    / skip$/.test(entry.label ?? ""),
  );
  const skipped = await act(
    page,
    skips.map((entry) => ({
      ref: entry.ref,
      action: "setPressed",
      args: [true],
    })),
  );
  expect(skipped.ok, skipped.error?.message).toBe(true);
  await repsField.fill("");
  const finish = await act(page, [{ ref: "Finish workout", action: "press" }]);
  expect(finish.error?.message).toContain("The workout didn't finish.");
  expect(finish.error?.message).toContain("Enter reps");
  await expect(page).toHaveURL(/\/workout\?workoutId=/);
  expect(failures).toEqual([]);
});

test("an assistant's approval doesn't carry over to a changed record", async ({
  page,
}) => {
  const other = await page.context().newPage();
  await setupClerkTestingToken({ page: other });
  const ask = page.getByRole("alertdialog", {
    name: "Allow your assistant to do this?",
  });
  // A change to what the person was asked about stops the step.
  await page.goto("/food");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page.getByLabel("Meal or snack").fill("Oats");
  await page.getByLabel("Calories · kcal").fill("350");
  await page.getByLabel("Protein · g", { exact: true }).fill("12");
  await page.getByRole("button", { name: "Add food", exact: true }).click();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await other.goto("/food");
  await expect(other.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const meal = act(page, [{ ref: "Remove Oats", action: "press" }]);
  await expect(ask).toContainText("Removes 350 kcal, 12g protein: Oats");
  await other.getByRole("button", { name: "Edit Oats", exact: true }).click();
  await other.getByLabel("Protein · g", { exact: true }).fill("14");
  await other.getByRole("button", { name: "Save food changes" }).click();
  await expect(other.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect(page.locator("[data-slot=entries]")).toContainText(
    "14g protein",
  );
  await ask.getByRole("button", { name: "Allow" }).click();
  const changed = await meal;
  expect(changed.ok).toBe(false);
  expect(changed.error?.message).toContain("while the person was deciding");
  // The page stays inert until the question has closed.
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Remove Oats", exact: true }),
  ).toBeVisible();
  // A long name can't push the record's version out of what UI SDK
  // compares: a change the words don't show still refuses the step.
  await page.goto("/settings");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page.getByLabel("Track carbs").check();
  await page
    .getByRole("button", { name: "Save settings", exact: true })
    .click();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page.goto("/food");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const long = `Oats ${"with berries ".repeat(13)}`.slice(0, 160).trim();
  await page.getByLabel("Meal or snack").fill(long);
  await page.getByLabel("Calories · kcal").fill("350");
  await page.getByLabel("Protein · g", { exact: true }).fill("12");
  await page.getByLabel("Carbs · g, optional").fill("20");
  await page.getByRole("button", { name: "Add food", exact: true }).click();
  await expect(
    page.getByRole("button", { name: `Remove ${long}`, exact: true }),
  ).toBeVisible();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await other.goto("/food");
  await expect(other.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const longMeal = act(page, [{ ref: `Remove ${long}`, action: "press" }]);
  await expect(ask).toBeVisible();
  await other
    .getByRole("button", { name: `Edit ${long}`, exact: true })
    .click();
  await other.getByLabel("Carbs · g, optional").fill("30");
  await other.getByRole("button", { name: "Save food changes" }).click();
  await expect(other.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect(page.locator("[data-slot=entries]")).toContainText("30g carbs");
  await ask.getByRole("button", { name: "Allow" }).click();
  const longResult = await longMeal;
  expect(longResult.ok).toBe(false);
  expect(longResult.error?.message).toContain("while the person was deciding");
  await expect(
    page.getByRole("button", { name: `Remove ${long}`, exact: true }),
  ).toBeVisible();
  // A change the question's words don't show refuses the step instead.
  await page.goto("/body");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page.getByLabel(/^Weight/).fill("72");
  await page.getByRole("button", { name: "Save weigh-in" }).click();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await other.goto("/body");
  await expect(other.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page.getByRole("button", { name: "All weigh-ins" }).click();
  const label = (await snapshot(page)).find((entry) =>
    (entry.label ?? "").startsWith("Remove weigh-in"),
  )?.label;
  const weighIn = act(page, [{ ref: label ?? "", action: "press" }]);
  await expect(ask).toContainText("Removes the weigh-in for");
  await other.getByLabel(/^Weight/).fill("73");
  await other.getByRole("button", { name: "Save weigh-in" }).click();
  await expect(other.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect(page.locator("[data-slot=list-row]").first()).toContainText(
    "73",
  );
  await ask.getByRole("button", { name: "Allow" }).click();
  const result = await weighIn;
  expect(result.ok).toBe(false);
  expect(result.error?.message).toContain("while the person was deciding");
  await expect(
    page.getByRole("button", { name: label ?? "", exact: true }),
  ).toHaveCount(1);
  // Both tabs finish saving before the other one closes.
  await expect(other.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await settleWrites(page.context());
  await other.close();
});

test("an assistant's approval does nothing once its record is gone", async ({
  page,
}) => {
  await page.goto("/food");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await page.getByLabel("Meal or snack").fill("Oats");
  await page.getByLabel("Calories · kcal").fill("350");
  await page.getByLabel("Protein · g", { exact: true }).fill("12");
  await page.getByRole("button", { name: "Add food", exact: true }).click();
  const remove = page.getByRole("button", { name: "Remove Oats", exact: true });
  await expect(remove).toBeVisible();
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const other = await page.context().newPage();
  await setupClerkTestingToken({ page: other });
  await other.goto("/food");
  await expect(other.locator("[data-slot=sync-state]")).toHaveText("Saved");
  const ask = page.getByRole("alertdialog", {
    name: "Allow your assistant to do this?",
  });
  const waiting = act(page, [{ ref: "Remove Oats", action: "press" }]);
  await expect(ask).toBeVisible();
  // The person removes the meal in another tab while deciding here.
  await other.getByRole("button", { name: "Remove Oats", exact: true }).click();
  await other
    .getByRole("alertdialog", { name: "Remove Oats?" })
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  await expect(other.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect(remove).toHaveCount(0);
  await ask.getByRole("button", { name: "Allow" }).click();
  const result = await waiting;
  expect(result.ok).toBe(false);
  expect(result.error?.message).toContain("changed or left the page");
  // Both tabs finish saving before the other one closes.
  await expect(other.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await expect(page.locator("[data-slot=sync-state]")).toHaveText("Saved");
  await settleWrites(page.context());
  await other.close();
});
