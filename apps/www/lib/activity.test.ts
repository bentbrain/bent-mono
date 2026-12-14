import assert from "node:assert/strict";
import { test } from "node:test";
import { readActivity, visibleMerges, weekStart } from "./activity";

const monday = Date.parse("2026-12-06T14:00:00Z");
const saturday = Date.parse("2026-12-12T01:00:00Z");

test("weekly merges roll over at midnight Monday in Brisbane", () => {
  assert.equal(weekStart(monday - 1), "2026-11-29T14:00:00Z");
  assert.equal(weekStart(monday), "2026-12-06T14:00:00Z");
  assert.equal(weekStart(saturday), weekStart(monday));
});

test("the counter uses GitHub's full search total and links to the same public query", async () => {
  const activity = await readActivity(saturday, async (path) => {
    const query = new URL(path, "https://api.github.com").searchParams;
    assert.equal(
      query.get("q"),
      "is:pr is:merged author:bentbrain is:public merged:>=2026-12-06T14:00:00Z",
    );
    return { total_count: 130, incomplete_results: false, items: [{}] };
  });
  assert.equal(activity.mergedPRs, 130);
  assert.equal(
    new URL(activity.searchUrl).searchParams.get("q"),
    "is:pr is:merged author:bentbrain is:public merged:>=2026-12-06T14:00:00Z",
  );
});

test("a real zero is distinct from incomplete or unavailable activity", async () => {
  for (const result of [
    null,
    { message: "unavailable" },
    { total_count: 0, incomplete_results: true },
  ]) {
    const activity = await readActivity(saturday, async () => result);
    assert.equal(activity.mergedPRs, null);
  }
  const empty = await readActivity(saturday, async () => ({
    total_count: 0,
    incomplete_results: false,
  }));
  assert.equal(empty.mergedPRs, 0);
});

test("the intro shows the count from 20 merges", async () => {
  for (const [total, shown] of [
    [0, null],
    [19, null],
    [20, 20],
    [130, 130],
  ] as const) {
    const activity = await readActivity(saturday, async () => ({
      total_count: total,
      incomplete_results: false,
    }));
    assert.equal(visibleMerges(activity), shown);
  }
  assert.equal(visibleMerges(null), null);
});
