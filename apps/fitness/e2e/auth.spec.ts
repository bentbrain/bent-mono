import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  clerk,
  clerkSetup,
  setupClerkTestingToken,
} from "@clerk/testing/playwright";
import { mkdir } from "node:fs/promises";
import { removeAccounts, testDatabase } from "./test-database";
import { settleWrites, trackWrites } from "./quiescence";
import { z } from "zod";
import { guideImagePath } from "@bent/fitness-contracts/guides";
import { serveGuidePictures } from "./guide-pictures";

/** Answers the app's own confirmation question in the page. */
async function answer(page: Page, choice: string) {
  const question = page.getByRole("alertdialog");
  await question.getByRole("button", { name: choice, exact: true }).click();
  await expect(question).toBeHidden();
}
const syntheticEmails = [
  "fitness-a+clerk_test@example.com",
  "fitness-b+clerk_test@example.com",
];
async function openBodyweight(page: Page) {
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Progress", exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "Page sections" })
    .getByRole("link", { name: "Bodyweight", exact: true })
    .click();
}
/** Removes the synthetic accounts' rows and their photos' objects. */
async function removeSyntheticAccounts() {
  for (const email of syntheticEmails) {
    const r = await fetch(
      "https://api.clerk.com/v1/users?email_address=" +
        encodeURIComponent(email),
      {
        headers: { Authorization: `Bearer ${process.env.CLERK_SECRET_KEY}` },
      },
    );
    if (!r.ok) throw new Error("Could not load synthetic users.");
    const users = z.array(z.object({ id: z.string() })).parse(await r.json());
    await removeAccounts(users.map((user) => user.id));
  }
}
test.beforeEach(async () => {
  // The configuration and marker checks run before any lookup or change.
  await (await testDatabase()).end();
  await removeSyntheticAccounts();
});
test.afterEach(async ({ context }) => {
  await settleWrites(context);
  // Cleanup after each test too, so a run that stops here leaves no photos
  // in the development bucket.
  await removeSyntheticAccounts();
});

test.beforeAll(async () => {
  await clerkSetup({ publishableKey: process.env.VITE_CLERK_PUBLISHABLE_KEY });
});
test.beforeEach(async ({ page, context }) => {
  trackWrites(context);
  await serveGuidePictures(context);
  await setupClerkTestingToken({ page });
});
test("real accounts sync workout drafts, food and weight and isolate photos and exports", async ({
  page,
  browser,
}, info) => {
  const writes: { url: string; body: string }[] = [];
  page.on("request", (request) => {
    const body = request.postData();
    if (
      request.method() === "POST" &&
      request.url().includes("/_serverFn/") &&
      body
    )
      writes.push({ url: request.url(), body });
  });
  await page.goto("/");
  await expect(
    page.getByRole("heading", {
      name: "Track strength sessions, runs, food and bodyweight.",
    }),
  ).toBeVisible();
  await clerk.signIn({
    page,
    emailAddress: "fitness-a+clerk_test@example.com",
  });
  await page.reload();
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  const setup = page.getByRole("button", { name: "Set up my plan" });
  if (await setup.isVisible()) await setup.click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Your week" }),
  ).toBeVisible();
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  await expect(page.locator("[data-feedback-host]")).toBeAttached();
  await page.getByLabel("Choose date").fill("2026-01-05");
  await expect(page).toHaveURL(/date=2026-01-05/);
  await page.getByRole("link", { name: "Edit repeating week" }).click();
  await page.getByLabel("Plan start date").fill("2026-01-05");
  await page
    .getByRole("button", { name: "Save settings", exact: true })
    .click();
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  await page
    .getByRole("navigation")
    .getByRole("link", { name: "Week", exact: true })
    .click();
  await page.getByLabel("Choose date").fill("2026-01-05");
  await expect(page).toHaveURL(/date=2026-01-05/);
  await mkdir("private/screenshots", { recursive: true });
  await page.screenshot({
    path: `private/screenshots/today-${info.project.name}.png`,
    fullPage: true,
  });
  await page
    .getByRole("link", { name: "View workout plan", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Log workout for Mon 5 Jan 2026" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Strength A", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("spinbutton", { name: /^Goblet squat set 1 weight(,|$)/ })
    .fill("8");
  await page
    .getByRole("button", { name: "Goblet squat set 1 complete", exact: true })
    .click();
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  await page.context().setOffline(true);
  await page
    .getByRole("spinbutton", { name: /^Goblet squat set 2 weight(,|$)/ })
    .fill("9");
  await expect(page.getByRole("status").first()).toContainText("Offline");
  await page
    .reload({ waitUntil: "domcontentloaded", timeout: 15000 })
    .catch((error: unknown) => {
      if (
        !(error instanceof Error) ||
        !error.message.includes("ERR_INTERNET_DISCONNECTED")
      )
        throw error;
    });
  await page.context().setOffline(false);
  await page.goto("/");
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  await page.getByRole("link", { name: "Resume workout", exact: true }).click();
  await page.reload();
  await expect(
    page.getByRole("spinbutton", {
      name: /^Goblet squat set 2 weight(,|$)/,
    }),
  ).toHaveValue("9");
  await page
    .getByRole("button", { name: "How to do Goblet squat", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("dialog", { name: "Goblet squat" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: /Watch tutorial/ }).first(),
  ).toHaveAttribute("href", "https://www.youtube.com/watch?v=MeIiIdhvXT4");
  const illustrated = page
    .locator("[data-slot=exercise-illustration] img")
    .first();
  await expect(illustrated).toHaveAttribute(
    "src",
    guideImagePath("squat") ?? "",
  );
  await expect
    .poll(() =>
      illustrated.evaluate(
        (element) =>
          element instanceof HTMLImageElement &&
          element.complete &&
          element.naturalWidth > 0,
      ),
    )
    .toBe(true);
  await expect(
    page.locator("[data-slot=exercise-illustration] a").first(),
  ).toHaveAttribute("target", "_blank");
  await page.screenshot({
    path: `private/screenshots/workout-${info.project.name}.png`,
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("spinbutton", {
      name: /^Goblet squat set 2 weight(,|$)/,
    }),
  ).toHaveValue("9");
  await page.getByRole("link", { name: "Food", exact: true }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Food" }),
  ).toBeVisible();
  await page.getByLabel("Choose date").fill("2026-01-05");
  await expect(page).toHaveURL(/date=2026-01-05/);
  await page.getByLabel("Meal or snack").fill("Synthetic lunch");
  await page.getByLabel("Calories · kcal").fill("600");
  await page.getByLabel("Protein · g", { exact: true }).fill("35");
  await page.getByRole("button", { name: "Add food", exact: true }).click();
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  await openBodyweight(page);
  await expect(
    page.getByRole("heading", { level: 1, name: "Bodyweight" }),
  ).toBeVisible();
  await page.getByLabel("Choose date").fill("2026-01-05");
  await expect(page).toHaveURL(/date=2026-01-05/);
  await page.getByLabel("Weight · kg", { exact: true }).fill("70");
  await page.getByRole("button", { name: "Save weigh-in" }).click();
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  const upload = page.getByRole("button", { name: "Upload equipment photo" });
  // A file Fitness doesn't store is turned away before it uploads.
  const refused = page.waitForEvent("filechooser");
  await upload.click();
  await (
    await refused
  ).setFiles({
    name: "synthetic-notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("not a photo"),
  });
  await expect(
    page.getByText("Choose a JPEG, PNG or WebP photo."),
  ).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await upload.click();
  await (
    await chooser
  ).setFiles({
    name: "synthetic-equipment.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
      "base64",
    ),
  });
  const photo = page.getByRole("img", {
    name: "synthetic-equipment.png",
    exact: true,
  });
  await expect(photo).toBeVisible();
  const photoUrl = await photo.getAttribute("src");
  if (!photoUrl) throw new Error("Missing private photo URL.");
  const ownPhoto = await page.request.get(photoUrl);
  expect(ownPhoto.status()).toBe(200);
  expect(ownPhoto.headers()["cache-control"]).toContain("no-store");
  const ownExport = await page.request.get("/api/export");
  expect(ownExport.status()).toBe(200);
  const exported = z
    .object({
      records: z.array(z.unknown()),
      photos: z.array(z.object({ name: z.string() })),
    })
    .parse(await ownExport.json());
  expect(
    exported.photos.some((p) => p.name === "synthetic-equipment.png"),
  ).toBe(true);
  const lastWrite = writes.at(-1);
  if (!lastWrite)
    throw new Error("Missing server write for CSRF verification.");
  expect(
    (
      await page.request.post(lastWrite.url, {
        headers: {
          Origin: "https://example.invalid",
          "Content-Type": "application/json",
        },
        data: lastWrite.body,
      })
    ).status(),
  ).toBe(403);
  const contextA2 = await browser.newContext({
    baseURL: "http://localhost:3025",
  });
  const pageA2 = await contextA2.newPage();
  await setupClerkTestingToken({ page: pageA2 });
  await pageA2.goto("/");
  await clerk.signIn({ page: pageA2, emailAddress: syntheticEmails[0] ?? "" });
  await pageA2.reload();
  await pageA2
    .getByRole("link", { name: "Resume workout", exact: true })
    .click();
  await expect(
    pageA2.getByRole("spinbutton", {
      name: /^Goblet squat set 2 weight(,|$)/,
    }),
  ).toHaveValue("9");
  await openBodyweight(pageA2);
  await expect(
    pageA2.getByRole("heading", { level: 1, name: "Bodyweight" }),
  ).toBeVisible();
  await pageA2.getByLabel("Choose date").fill("2026-01-05");
  await expect(pageA2).toHaveURL(/date=2026-01-05/);
  await expect(
    pageA2.getByLabel("Date (weigh-in)", { exact: true }),
  ).toHaveValue("2026-01-05");
  await pageA2.getByLabel("Weight · kg", { exact: true }).fill("71");
  await pageA2.getByRole("button", { name: "Save weigh-in" }).click();
  await expect(pageA2.getByRole("status").first()).toHaveText("Saved");
  await openBodyweight(page);
  await expect(
    page.getByRole("heading", { level: 1, name: "Bodyweight" }),
  ).toBeVisible();
  await page.getByLabel("Choose date").fill("2026-01-05");
  await expect(page).toHaveURL(/date=2026-01-05/);
  await page.getByLabel("Weight · kg", { exact: true }).fill("72");
  await page.getByRole("button", { name: "Save weigh-in" }).click();
  await expect(
    page.getByRole("heading", { name: "Review the conflict" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Use cloud version for this record" })
    .click();
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await pageA2.getByRole("link", { name: "Settings", exact: true }).click();
  await pageA2
    .getByLabel("Goal", { exact: true })
    .fill("Synthetic private cloud goal");
  await pageA2
    .getByRole("button", { name: "Save settings", exact: true })
    .click();
  await expect(pageA2.getByRole("status").first()).toHaveText("Saved");
  await page.getByLabel("Goal", { exact: true }).fill("Stale device goal");
  await page
    .getByRole("button", { name: "Save settings", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Review the conflict" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Use cloud version for this record" })
    .click();
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  await expect(page.getByLabel("Goal", { exact: true })).toHaveValue(
    "Synthetic private cloud goal",
  );
  await page
    .getByRole("radiogroup", { name: "Display units" })
    .getByRole("radio", { name: "Pounds" })
    .click();
  await page
    .getByRole("button", { name: "Save settings", exact: true })
    .click();
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  await pageA2.reload();
  await pageA2.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(pageA2.getByLabel("Goal", { exact: true })).toHaveValue(
    "Synthetic private cloud goal",
  );
  await contextA2.close();
  await openBodyweight(page);
  const pounds = page.getByLabel("Weight · lb", { exact: true });
  await pounds.fill("154.35");
  expect(
    await pounds.evaluate(
      (element) =>
        element instanceof HTMLInputElement && element.checkValidity(),
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Save weigh-in" }).click();
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  await page.getByText("All weigh-ins", { exact: true }).click();
  await expect(
    page
      .locator("[data-slot=list-row]")
      .getByText("154.35 lb", { exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("link", { name: /Repeating week and routines/ }).click();
  for (const day of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"])
    await page
      .getByRole("radiogroup", { name: day, exact: true })
      .getByRole("radio", { name: "Rest" })
      .click();
  await page
    .getByRole("button", { name: "Save settings", exact: true })
    .click();
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  await page
    .getByRole("navigation")
    .getByRole("link", { name: "Week", exact: true })
    .click();
  await page.getByRole("link", { name: "Resume workout", exact: true }).click();
  await page.getByText("Discard this workout", { exact: true }).click();
  await page
    .getByRole("button", { name: "Discard draft", exact: true })
    .click();
  await answer(page, "Discard draft");
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  await expect(
    page.getByText("No training days are scheduled.", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Log run", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("link", { name: "Record an unscheduled run", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Record your completed run" }),
  ).toBeVisible();
  // Keep the hosted loader intact and intercept only its isolated panel UI.
  // Its real selection handler must redact the goal and remove it from ancestor context.
  await page.route("https://toolbar.bent.build/toolbar?**", async (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<pre id="context"></pre><script>addEventListener('message',event=>{if(event.data.type==='feedback:selected')document.querySelector('#context').textContent=JSON.stringify(event.data.context)});</script>`,
    }),
  );
  await page
    .getByRole("navigation")
    .getByRole("link", { name: "Week", exact: true })
    .click();
  await page.reload();
  await expect(page.locator("[data-slot=page-description]")).toHaveText(
    "Synthetic private cloud goal",
  );
  const panel = page
    .frames()
    .find((frame) =>
      frame.url().startsWith("https://toolbar.bent.build/toolbar?"),
    );
  if (!panel) throw new Error("Toolbar panel did not load.");
  await expect(panel.locator("#context")).toBeAttached();
  for (const selector of [
    "[data-slot=page-description]",
    "[data-slot=content] > section",
  ]) {
    await panel.evaluate(() =>
      window.parent.postMessage(
        { type: "feedback:select" },
        "http://localhost:3025",
      ),
    );
    await expect(page.locator("html")).toHaveCSS("cursor", "crosshair");
    await page.locator(selector).dispatchEvent("click");
    await expect(panel.locator("#context")).not.toContainText(
      "Synthetic private cloud goal",
    );
    await expect(panel.locator("#context")).toContainText(
      selector === "[data-slot=page-description]"
        ? '"tag":"p"'
        : '"tag":"section"',
    );
    if (selector === "[data-slot=page-description]")
      await expect(panel.locator("#context")).toContainText(
        "[Private element]",
      );
  }

  const contextB = await browser.newContext({
    baseURL: "http://localhost:3025",
  });
  const pageB = await contextB.newPage();
  await setupClerkTestingToken({ page: pageB });
  await pageB.goto("/");
  await clerk.signIn({ page: pageB, emailAddress: syntheticEmails[1] ?? "" });
  await pageB.reload();
  await expect(
    pageB.getByRole("button", { name: "Set up my plan" }),
  ).toBeVisible();
  expect((await pageB.request.get(photoUrl)).status()).toBe(404);
  const otherExport = z
    .object({ records: z.array(z.unknown()), photos: z.array(z.unknown()) })
    .parse(await (await pageB.request.get("/api/export")).json());
  expect(otherExport.records).toHaveLength(0);
  expect(otherExport.photos).toHaveLength(0);
  await clerk.signOut({ page: pageB });
  expect((await pageB.request.get(photoUrl)).status()).toBe(403);
  await clerk.signIn({
    page: pageB,
    emailAddress: "fitness-denied+clerk_test@example.com",
  });
  await pageB.reload();
  await expect(
    pageB.getByText(
      "This account needs an invitation. Contact the app owner.",
      { exact: true },
    ),
  ).toBeVisible();
  expect((await pageB.request.get("/api/export")).status()).toBe(403);
  await contextB.close();
});

/** The name of the server function `url` calls, or null. */
function serverFn(url: string) {
  const id = new URL(url).pathname.split("/_serverFn/")[1] ?? "";
  try {
    const name: unknown = Reflect.get(
      JSON.parse(Buffer.from(id, "base64url").toString()) as object,
      "export",
    );
    return typeof name === "string" ? name : null;
  } catch {
    return null;
  }
}
/** Signs in as `email` on the open page and waits for its account to load. */
async function signInAs(page: Page, email: string) {
  await clerk.signIn({ page, emailAddress: email });
  await page.reload();
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  const setup = page.getByRole("button", { name: "Set up my plan" });
  if (await setup.isVisible()) await setup.click();
  await expect(page.getByRole("status").first()).toHaveText("Saved");
}
const weighIns = async (page: Page) =>
  z
    .object({ records: z.array(z.object({ data: z.unknown() })) })
    .parse(await (await page.request.get("/api/export")).json())
    .records.filter(
      (record) =>
        typeof record.data === "object" &&
        record.data !== null &&
        Reflect.get(record.data, "kind") === "weight",
    );

test("changes one account queued aren't sent once another signs in, and send when it signs back in", async ({
  page,
}) => {
  await page.goto("/");
  await signInAs(page, syntheticEmails[0] ?? "");
  await openBodyweight(page);
  // The first save is slow: it goes out only when the test lets it.
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = 0;
  await page.route("**/_serverFn/**", async (route) => {
    const name = serverFn(route.request().url()) ?? "";
    if (!name.startsWith("save_") || held > 0) return route.continue();
    held += 1;
    await released;
    await route.continue().catch(() => undefined);
  });
  const weighIn = async (date: string, kg: string) => {
    await page.getByLabel("Date (weigh-in)", { exact: true }).fill(date);
    await page.getByLabel("Weight · kg", { exact: true }).fill(kg);
    await page.getByRole("button", { name: "Save weigh-in" }).click();
  };
  await weighIn("2026-01-05", "70");
  await expect.poll(() => held).toBe(1);
  // The form is ready for the next weigh-in.
  await expect(page.getByLabel("Weight · kg", { exact: true })).toHaveValue("");
  // A second weigh-in waits behind that save.
  await weighIn("2026-01-06", "71");
  const pending = () =>
    page.evaluate(() =>
      Object.keys(localStorage)
        .filter((key) => key.startsWith("fitness:pending:v2:"))
        .sort(),
    );
  await expect.poll(pending).toHaveLength(2);
  const queued = await pending();
  // Account A signs out and B signs in before that save goes out.
  await clerk.signOut({ page });
  await clerk.signIn({ page, emailAddress: syntheticEmails[1] ?? "" });
  await expect(
    page.getByRole("button", { name: "Set up my plan" }),
  ).toBeVisible();
  release();
  // B's session receives nothing of A's, and A's changes stay queued.
  await page.waitForTimeout(2000);
  expect(await weighIns(page)).toEqual([]);
  expect(await pending()).toEqual(queued);
  await page.unroute("**/_serverFn/**");

  // A signs back in, and the changes send.
  await clerk.signOut({ page });
  await signInAs(page, syntheticEmails[0] ?? "");
  await expect.poll(pending).toEqual([]);
  await expect
    .poll(async () => JSON.stringify(await weighIns(page)))
    .toContain('"date":"2026-01-06","kg":71');
  expect(JSON.stringify(await weighIns(page))).toContain(
    '"date":"2026-01-05","kg":70',
  );
});

test("a save Fitness kept while the account switched, and one queued behind it, both settle once it returns", async ({
  page,
}) => {
  await page.goto("/");
  await signInAs(page, syntheticEmails[0] ?? "");
  await openBodyweight(page);
  // Fitness keeps the first weigh-in; its reply waits until the test lets it.
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = false;
  let responseStatus: number | undefined;
  await page.route("**/_serverFn/**", async (route) => {
    const name = serverFn(route.request().url()) ?? "";
    if (!name.startsWith("save_") || held) return route.continue();
    held = true;
    const response = await route.fetch();
    const body = await response.text();
    responseStatus = response.status();
    await released;
    await route.fulfill({ response, body }).catch(() => undefined);
  });
  const weighIn = async (date: string, kg: string) => {
    await page.getByLabel("Date (weigh-in)", { exact: true }).fill(date);
    await page.getByLabel("Weight · kg", { exact: true }).fill(kg);
    await page.getByRole("button", { name: "Save weigh-in" }).click();
  };
  await weighIn("2026-01-05", "70");
  await expect.poll(() => responseStatus).toBe(200);
  expect(await weighIns(page)).toContainEqual({
    data: { kind: "weight", date: "2026-01-05", kg: 70 },
  });
  await expect(page.getByLabel("Weight · kg", { exact: true })).toHaveValue("");
  await weighIn("2026-01-06", "71");
  const pending = () =>
    page.evaluate(() =>
      Object.keys(localStorage)
        .filter((key) => key.startsWith("fitness:pending:v2:"))
        .sort(),
    );
  await expect.poll(pending).toHaveLength(2);
  const queued = await pending();
  await clerk.signOut({ page });
  await clerk.signIn({ page, emailAddress: syntheticEmails[1] ?? "" });
  await expect(
    page.getByRole("button", { name: "Set up my plan" }),
  ).toBeVisible();
  release();
  // Both of A's changes stay in the browser, the kept one too.
  await page.waitForTimeout(2000);
  expect(await weighIns(page)).toEqual([]);
  expect(await pending()).toEqual(queued);
  await page.unroute("**/_serverFn/**");

  // Back in A, the kept change settles as Fitness has it and the other
  // saves, each once.
  await clerk.signOut({ page });
  await signInAs(page, syntheticEmails[0] ?? "");
  await expect.poll(pending).toEqual([]);
  await expect.poll(async () => (await weighIns(page)).length).toBe(2);
  const saved = JSON.stringify(await weighIns(page));
  expect(saved).toContain('"date":"2026-01-05","kg":70');
  expect(saved).toContain('"date":"2026-01-06","kg":71');
});
