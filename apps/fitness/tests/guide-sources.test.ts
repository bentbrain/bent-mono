import { expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { catalogue } from "@bent/fitness-contracts/catalogue";
import { guides } from "@bent/fitness-contracts/guides";
import {
  guideChecksum,
  guidesDirectory,
  illustrationChecksum,
  readSource,
  sourcesDirectory,
} from "../scripts/guide-source";

// A guide's text, video and illustration were reviewed together against the
// video's demonstration. Changing any one of them needs a new review and
// `bun scripts/guides.ts install`, which records new checksums.

test("every catalogue exercise has a guide and a reviewed source", () => {
  const sources = readdirSync(sourcesDirectory)
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .sort();
  expect(sources).toEqual(guides.map((guide) => guide.id).sort());
  expect(catalogue.map((entry) => entry.id).sort()).toEqual(sources);
});

for (const guide of guides)
  test(`the ${guide.id} guide, video and illustration match their review`, () => {
    const source = readSource(guide.id);
    expect(source.id).toBe(guide.id);
    expect(source.video.id).toBe(guide.video);
    expect(source.checksums.guide).toBe(guideChecksum(guide));
    expect(source.checksums.illustration).toBe(illustrationChecksum(guide.id));
    expect(["passed", "accepted"]).toContain(source.review.result);
    expect(source.review.reviewed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(source.review.approved).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(source.variation.phases).toHaveLength(3);
    const [start, end] = source.video.demo;
    expect(end).toBeGreaterThan(start);
    expect(
      existsSync(new URL(`thumbs/${guide.id}.jpg`, guidesDirectory)),
    ).toBe(true);
  });
