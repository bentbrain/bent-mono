import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  bearer as fakeBearer,
  configure,
  installClerkFake,
  iosClient,
  resource,
  syntheticOwner,
} from "./clerk-fake";
import { isolatedSchema } from "./isolated-schema";

const fake = installClerkFake();
const configured = Boolean(process.env.FITNESS_TEST_DATABASE_URL);
if (process.env.CI && !configured)
  throw new Error("FITNESS_TEST_DATABASE_URL is required in CI.");
// This suite counts reports across every account, so it runs in a schema
// of its own, dropped when it ends.
const isolated = isolatedSchema("fitness_reports");
if (configured) configure(process.env.FITNESS_TEST_DATABASE_URL ?? "");
const environment = { ...process.env };
const { database } = await import("../src/server/db");
const api = await import("../src/server/app-api");
const reports = await import("../src/server/illustration-reports");
const { appContract } = await import("@bent/fitness-contracts");
const { guides } = await import("@bent/fitness-contracts/guides");
const { reportCopy } = await import("@bent/fitness-contracts/reports");

const owner = syntheticOwner.id;
const squat = guides.find((guide) => guide.id === "squat");
if (!squat) throw new Error("The squat guide is missing.");
/** A revision no sheet in the manifest has. */
const unserved = "0000000000";

function token(scopes = ["openid", "fitness:read", "fitness:write"]) {
  const value = "oat_" + crypto.randomUUID();
  fake.oauth.set(value, {
    userId: owner,
    clientId: iosClient,
    scopes,
    aud: resource,
  });
  return value;
}
function report(value: unknown, scopes?: string[]) {
  return api.handleIllustrationReport(
    fakeBearer(
      token(scopes),
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-Fitness-Contract": String(appContract),
        },
        body: JSON.stringify(value),
      },
      "/api/app/illustration-reports",
    ),
  );
}
async function body(response: Response) {
  return (await response.json()) as Record<string, unknown>;
}
const rows = async () => [
  ...(await database()`SELECT owner_id, exercise, revision, reason, note, status, resolved_at FROM fitness_illustration_reports ORDER BY created_at, reason`),
];

beforeAll(async () => {
  if (!configured) return;
  await isolated.create();
  await database().unsafe(
    await Bun.file(new URL("../schema.sql", import.meta.url)).text(),
  );
});
afterAll(async () => {
  if (configured) await isolated.drop();
});
beforeEach(async () => {
  fake.reset();
  Object.assign(process.env, environment);
  if (!configured) return;
  await database()`DELETE FROM fitness_illustration_reports`;
});

describe.skipIf(!configured)("illustration reports", () => {
  test("keep one open report per account and sheet, updating its reason and note", async () => {
    const first = await report({
      exercise: "squat",
      revision: squat.revision,
      reason: "body",
      note: "  The knees cave in  ",
    });
    expect(first.status).toBe(200);
    expect(await body(first)).toEqual({ status: "sent" });
    const again = await report({
      exercise: "squat",
      revision: squat.revision,
      reason: "labels",
    });
    expect(await body(again)).toEqual({ status: "updated" });
    expect(await rows()).toEqual([
      expect.objectContaining({
        owner_id: owner,
        exercise: "squat",
        revision: squat.revision,
        reason: "labels",
        note: "",
        status: "open",
        resolved_at: null,
      }),
    ]);
    // Two reports at once still leave one open report.
    const both = await Promise.all(
      ["video", "equipment"].map((reason) =>
        report({ exercise: "squat", revision: squat.revision, reason }),
      ),
    );
    expect(both.map((response) => response.status)).toEqual([200, 200]);
    expect(await rows()).toHaveLength(1);
  });

  test("accept any sheet Fitness serves, including one whose guide a newer build has", async () => {
    // The website serves this sheet before its catalogue entry reaches the
    // guides here, and an iPhone build that has the guide can report it.
    const staged = "barbell-back-squat-2028c2c7f9";
    const sheet = `${staged}.png`;
    const manifest = (await Bun.file(
      new URL("../public/exercise-guides/manifest.json", import.meta.url),
    ).json()) as { pictures: Record<string, string> };
    expect(Object.keys(manifest.pictures)).toContain(sheet);
    const response = await report({
      exercise: "barbell-back-squat",
      revision: "2028c2c7f9",
      reason: "body",
    });
    expect(response.status).toBe(200);
    expect(await body(response)).toEqual({ status: "sent" });
  });

  test("refuse exercises without an illustration, sheets Fitness doesn't serve and bad bodies", async () => {
    const custom = await report({
      exercise: "custom-cable-face-pull",
      revision: squat.revision,
      reason: "body",
    });
    expect(custom.status).toBe(422);
    expect(await body(custom)).toEqual({
      error: reportCopy.unknownExercise,
      code: "invalid_request",
    });
    const unknown = await report({
      exercise: "squat",
      revision: unserved,
      reason: "body",
    });
    expect(unknown.status).toBe(422);
    expect((await body(unknown)).error).toBe(reportCopy.unknownRevision);
    const other = await report({
      exercise: "squat",
      revision: squat.revision,
      reason: "other",
    });
    expect(other.status).toBe(400);
    expect((await body(other)).error).toBe(reportCopy.explainOther);
    const large = await report({
      exercise: "squat",
      revision: squat.revision,
      reason: "other",
      note: "x".repeat(9000),
    });
    expect(large.status).toBe(413);
    expect(await rows()).toEqual([]);
  });

  test("from the website, belong to the account that sent them", async () => {
    const report = {
      exercise: "squat",
      revision: squat.revision,
      reason: "body",
    } as const;
    await expect(
      reports.saveWebsiteReport("user_second", owner, report),
    ).rejects.toThrow(reportCopy.signInChanged);
    expect(await rows()).toEqual([]);
    expect(await reports.saveWebsiteReport(owner, owner, report)).toEqual({
      status: "sent",
    });
    expect((await rows()).map((row) => row.owner_id)).toEqual([owner]);
  });

  test("need write access from the app", async () => {
    const response = await report(
      { exercise: "squat", revision: squat.revision, reason: "body" },
      ["openid", "fitness:read"],
    );
    expect(response.status).toBe(403);
    expect((await body(response)).code).toBe("insufficient_scope");
    expect(await rows()).toEqual([]);
  });

  test("list open reports by sheet without accounts, and resolve them", async () => {
    const bench = guides.find((guide) => guide.id === "bench");
    if (!bench) throw new Error("The bench guide is missing.");
    await reports.saveIllustrationReport(owner, {
      exercise: "squat",
      revision: squat.revision,
      reason: "body",
      note: "The knees cave in",
    });
    await reports.saveIllustrationReport("user_second", {
      exercise: "squat",
      revision: squat.revision,
      reason: "other",
      note: "The plate is missing",
    });
    await reports.saveIllustrationReport("user_third", {
      exercise: "squat",
      revision: squat.revision,
      reason: "body",
    });
    await reports.saveIllustrationReport(owner, {
      exercise: "bench",
      revision: bench.revision,
      reason: "video",
    });
    const open = await reports.openIllustrationReports();
    expect(open).toEqual([
      expect.objectContaining({
        exercise: "squat",
        revision: squat.revision,
        current: true,
        reports: 3,
        reasons: { body: 2, other: 1 },
        notes: ["The knees cave in", "The plate is missing"],
      }),
      expect.objectContaining({
        exercise: "bench",
        reports: 1,
        reasons: { video: 1 },
        notes: [],
      }),
    ]);
    expect(JSON.stringify(open)).not.toContain(owner);
    expect(JSON.stringify(open)).not.toContain("user_second");

    expect(
      await reports.resolveIllustrationReports("squat", squat.revision),
    ).toBe(3);
    expect(await reports.resolveIllustrationReports("squat", null)).toBe(0);
    expect(
      (await reports.openIllustrationReports()).map((sheet) => sheet.exercise),
    ).toEqual(["bench"]);
    // Once resolved, the same person can report the sheet again.
    expect(
      await reports.saveIllustrationReport(owner, {
        exercise: "squat",
        revision: squat.revision,
        reason: "labels",
      }),
    ).toEqual({ status: "sent" });
    const statuses = (await rows())
      .filter((row) => row.owner_id === owner && row.exercise === "squat")
      .map((row) => row.status);
    expect(statuses.sort()).toEqual(["open", "resolved"]);
  });

  test("appear in the account export", async () => {
    await reports.saveIllustrationReport(owner, {
      exercise: "squat",
      revision: squat.revision,
      reason: "equipment",
      note: "The dumbbell has no handle",
    });
    await reports.saveIllustrationReport("user_second", {
      exercise: "squat",
      revision: squat.revision,
      reason: "body",
    });
    const response = await api.handleExport(
      fakeBearer(
        token(),
        { headers: { "X-Fitness-Contract": String(appContract) } },
        "/api/app/export",
      ),
    );
    expect(response.status).toBe(200);
    const exported = (await response.json()) as {
      illustrationReports: unknown[];
    };
    expect(exported.illustrationReports).toEqual([
      {
        exercise: "squat",
        revision: squat.revision,
        reason: "equipment",
        note: "The dumbbell has no handle",
        status: "open",
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
        resolvedAt: null,
      },
    ]);
  });
});
