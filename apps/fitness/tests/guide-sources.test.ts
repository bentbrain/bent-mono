import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { catalogue } from "@bent/fitness-contracts/catalogue";
import {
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
import { picturesIn } from "../scripts/guide-assets";
import { readFileSync } from "node:fs";

// A guide's text, video, variation, sheet and thumbnail were reviewed
// together against the video's demonstration. Changing any of them needs a
// new review and `bun scripts/guides.ts approve` and `install`, which record
// new checksums and the guide's revision.

test("every catalogue exercise has a guide and a reviewed source", () => {
  const sources = readdirSync(sourcesDirectory)
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .sort();
  expect(sources).toEqual(guides.map((guide) => guide.id).sort());
  expect(catalogue.map((entry) => entry.id).sort()).toEqual(sources);
});

for (const guide of guides)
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
    expect(guideImagePath(guide.id)).toBe(
      `/exercise-guides/${guide.id}-${guide.revision}.png`,
    );
    expect(guideThumbPath(guide.id)).toBe(
      `/exercise-guides/thumbs/${guide.id}-${guide.revision}.jpg`,
    );
    expect(source.review.reviewed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(source.review.approved).toMatch(/^\d{4}-\d{2}-\d{2}$/);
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
