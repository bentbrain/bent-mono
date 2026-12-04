import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { catalogue } from "@bent/fitness-contracts/catalogue";
import {
  guideIllustrated,
  guideImagePath,
  guidePicturesUrl,
  guides,
  guideThumbPath,
} from "@bent/fitness-contracts/guides";
import {
  guideChecksum,
  illustrationFiles,
  illustrationRevision,
  readCommittedSource,
  sourceChecksum,
  sourcesDirectory,
} from "../scripts/guide-source";
import {
  legacyPictures,
  parseManifest,
  picturesUrl,
  readManifest,
} from "../scripts/guide-assets";
import type { Manifest } from "../scripts/guide-assets";
import { spawnSync } from "node:child_process";

const manifest = readManifest();

// A guide's text, video, variation, sheet and thumbnail were reviewed
// together against the video's demonstration. Changing any of them needs a
// new review and `bun scripts/guides.ts approve` and `install`, which record
// new checksums and the guide's revision. A guide without a sheet is
// recorded with `record`. The pictures live in the asset bucket, so their
// checksums are checked against the manifest, which lists each file's hash.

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
    const files = illustrationFiles(guide.id, guide.revision);
    expect(source.checksums).toEqual({
      guide: guideChecksum(guide),
      source: sourceChecksum(source),
      illustration: manifest.pictures[files.sheet],
      thumbnail: manifest.pictures[files.thumbnail],
    });
    expect(manifest.encoded[files.encodedSheet]).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.encoded[files.encodedThumbnail]).toMatch(/^[0-9a-f]{64}$/);
    expect(guide.revision).toBe(
      illustrationRevision(
        source.checksums.illustration,
        source.checksums.thumbnail,
      ),
    );
    expect(guideIllustrated(guide.id)).toBe(true);
    expect(guideImagePath(guide.id)).toBe(
      `https://assets.bent.build/fitness/exercise-guides/${guide.id}-${guide.revision}.avif`,
    );
    expect(guideThumbPath(guide.id)).toBe(
      `https://assets.bent.build/fitness/exercise-guides/thumbs/${guide.id}-${guide.revision}.avif`,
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

test("both apps and the release check load pictures from the same bucket", () => {
  expect(guidePicturesUrl).toBe(picturesUrl);
  expect(new URL(picturesUrl).hostname).toBe("assets.bent.build");
});

test("every sheet in the manifest has its thumbnail and AVIF copies", () => {
  const sheets = Object.keys(manifest.pictures).flatMap((path) => {
    const match = /^([a-z0-9-]+)-([0-9a-f]{10})\.png$/.exec(path);
    return match?.[1] && match[2] ? [[match[1], match[2]] as const] : [];
  });
  expect(sheets.length).toBeGreaterThan(0);
  const expected = new Set<string>();
  for (const [id, revision] of sheets) {
    const files = illustrationFiles(id, revision);
    expect(manifest.pictures[files.thumbnail]).toBeDefined();
    expect(manifest.encoded[files.encodedSheet]).toBeDefined();
    expect(manifest.encoded[files.encodedThumbnail]).toBeDefined();
    expected.add(files.encodedSheet).add(files.encodedThumbnail);
  }
  expect(Object.keys(manifest.encoded).sort()).toEqual([...expected].sort());
});

// Installed iPhone builds and open pages load these pictures, and releases
// ship only current main, so a change may add pictures but never drop or
// alter one that main lists. CI checks out main's history; a local checkout
// without it still checks the original plain pictures.
test("no change drops or alters a picture main serves", () => {
  const path = "apps/fitness/public/exercise-guides/manifest.json";
  const main = spawnSync("git", ["show", `origin/main:${path}`], {
    encoding: "utf8",
  });
  const known = spawnSync("git", ["rev-parse", "--verify", "origin/main"], {
    encoding: "utf8",
  });
  if (process.env.CI) expect(known.status).toBe(0);
  const released: Manifest =
    main.status === 0
      ? (parseManifest(JSON.parse(main.stdout)) as Manifest)
      : { pictures: {}, encoded: {} };
  for (const [file, hash] of Object.entries({
    ...legacyPictures,
    ...released.pictures,
  }))
    expect({ file, hash: manifest.pictures[file] }).toEqual({ file, hash });
  for (const [file, hash] of Object.entries(released.encoded))
    expect({ file, hash: manifest.encoded[file] }).toEqual({ file, hash });
});
