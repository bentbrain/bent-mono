import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { catalogue } from "@bent/fitness-contracts/catalogue";
import {
  guideIllustrated,
  guideImagePath,
  guides,
  guideThumbPath,
} from "@bent/fitness-contracts/guides";
import {
  guideChecksum,
  illustrationChecksum,
  illustrationRevision,
  readCommittedSource,
  sourceChecksum,
  sourcesDirectory,
  thumbnailChecksum,
} from "../scripts/guide-source";
import { legacyPictures, picturesIn } from "../scripts/guide-assets";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

// A guide's text, video, variation, sheet and thumbnail were reviewed
// together against the video's demonstration. Changing any of them needs a
// new review and `bun scripts/guides.ts approve` and `install`, which record
// new checksums and the guide's revision. A guide without a sheet is
// recorded with `record`.

test("every catalogue exercise has a guide and a reviewed source", () => {
  const sources = readdirSync(sourcesDirectory)
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .sort();
  expect(sources).toEqual(guides.map((guide) => guide.id).sort());
  expect(catalogue.map((entry) => entry.id).sort()).toEqual(sources);
});

for (const guide of guides.filter((item) => item.revision))
  test(`the ${guide.id} guide, source, sheet and thumbnail match their review`, () => {
    const source = readCommittedSource(guide.id);
    expect(source.video.id).toBe(guide.video);
    expect(source.checksums).toEqual({
      guide: guideChecksum(guide),
      source: sourceChecksum(source),
      illustration: illustrationChecksum(guide.id, guide.revision),
      thumbnail: thumbnailChecksum(guide.id, guide.revision),
    });
    expect(guide.revision).toBe(
      illustrationRevision(
        source.checksums.illustration,
        source.checksums.thumbnail,
      ),
    );
    expect(guideIllustrated(guide.id)).toBe(true);
    expect(guideImagePath(guide.id)).toBe(
      `/exercise-guides/${guide.id}-${guide.revision}.png`,
    );
    expect(guideThumbPath(guide.id)).toBe(
      `/exercise-guides/thumbs/${guide.id}-${guide.revision}.jpg`,
    );
    expect(source.review?.reviewed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(source.review?.approved).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const [start, end] = source.video.demo;
    expect(end).toBeGreaterThan(start);
  });

// A guide without an illustration shows its text and video. Its record
// covers both, so they can't change without a new record either.
for (const guide of guides.filter((item) => !item.revision))
  test(`the ${guide.id} guide and source match their record and have no sheet`, () => {
    const source = readCommittedSource(guide.id);
    expect(source.video.id).toBe(guide.video);
    expect(source.checksums).toEqual({
      guide: guideChecksum(guide),
      source: sourceChecksum(source),
      illustration: "",
      thumbnail: "",
    });
    expect(source.review).toBeUndefined();
    expect(guideIllustrated(guide.id)).toBe(false);
    expect(guideImagePath(guide.id)).toBeUndefined();
    expect(guideThumbPath(guide.id)).toBeUndefined();
    const [start, end] = source.video.demo;
    expect(end).toBeGreaterThan(start);
  });

test("the picture manifest lists every picture the site serves", () => {
  const directory = new URL("../public/exercise-guides/", import.meta.url);
  const manifest = JSON.parse(
    readFileSync(new URL("manifest.json", directory), "utf8"),
  ) as { pictures: Record<string, string> };
  expect(manifest.pictures).toEqual(picturesIn(directory));
});

// Installed iPhone builds load these pictures from the website, and releases
// ship only current main, so a change may add pictures but never drop or
// alter one that main lists. CI checks out main's history; a local checkout
// without it still checks the original plain pictures.
test("no change drops or alters a picture main serves", () => {
  const manifest = "apps/fitness/public/exercise-guides/manifest.json";
  const main = spawnSync("git", ["show", `origin/main:${manifest}`], {
    encoding: "utf8",
  });
  const known = spawnSync("git", ["rev-parse", "--verify", "origin/main"], {
    encoding: "utf8",
  });
  if (process.env.CI) expect(known.status).toBe(0);
  const released: Record<string, string> = {
    ...legacyPictures,
    ...(main.status === 0
      ? (JSON.parse(main.stdout) as { pictures: Record<string, string> })
          .pictures
      : {}),
  };
  const current = picturesIn(
    new URL("../public/exercise-guides/", import.meta.url),
  );
  for (const [path, hash] of Object.entries(released))
    expect({ path, hash: current[path] }).toEqual({ path, hash });
});
