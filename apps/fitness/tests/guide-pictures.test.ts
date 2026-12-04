import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { cacheControl, contentType, sha256 } from "../scripts/guide-assets";
import type { Manifest } from "../scripts/guide-assets";
import sharp from "sharp";
import {
  encodedProblem,
  encodeSheet,
  encodeThumbnail,
  keyFor,
  manifestText,
  planUpload,
} from "../scripts/guide-pictures";
import type { Bucket, Stored } from "../scripts/guide-pictures";

const bytes = (text: string) => Buffer.from(text);
const pictures = {
  "row.png": bytes("legacy row"),
  "row-aaaaaaaaaa.png": bytes("row sheet"),
  "thumbs/row-aaaaaaaaaa.jpg": bytes("row thumb"),
};
const encoded = {
  "row-aaaaaaaaaa.avif": bytes("row sheet, smaller"),
  "thumbs/row-aaaaaaaaaa.avif": bytes("row thumb, smaller"),
};
const hashes = (files: Record<string, Buffer>) =>
  Object.fromEntries(
    Object.entries(files).map(([path, file]) => [path, sha256(file)]),
  );
const manifest: Manifest = {
  pictures: hashes(pictures),
  encoded: hashes(encoded),
};
const files: [string, Buffer][] = [
  ...Object.entries({ ...pictures, ...encoded }),
  ["manifest.json", bytes(manifestText(manifest))],
];

/** A bucket holding `objects` by key, as a single-part upload stores them. */
function bucket(objects: Record<string, Buffer>, headers = true): Bucket {
  return {
    async stat(key): Promise<Stored | undefined> {
      const object = objects[key];
      if (!object) return undefined;
      const path = key.split("/exercise-guides/")[1] ?? "";
      return {
        etag: `"${createHash("md5").update(object).digest("hex")}"`,
        ...(headers && {
          contentType: contentType(path),
          cacheControl: cacheControl(path),
        }),
      };
    },
    async read(key) {
      const object = objects[key];
      if (!object) throw new Error(`No ${key}`);
      return object;
    },
  };
}
const stored = (list: [string, Buffer][]) =>
  Object.fromEntries(list.map(([path, file]) => [keyFor(path), file]));

test("files live under fitness/exercise-guides in the bucket", () => {
  expect(keyFor("thumbs/row-aaaaaaaaaa.avif")).toBe(
    "fitness/exercise-guides/thumbs/row-aaaaaaaaaa.avif",
  );
});

test("an empty bucket gets every file, the manifest last", async () => {
  const { plan, conflicts } = await planUpload(manifest, files, bucket({}));
  expect(conflicts).toEqual([]);
  expect(plan.map((step) => [step.path, step.action])).toEqual(
    files.map(([path]) => [path, "add"]),
  );
});

test("a bucket in step needs nothing", async () => {
  const { plan, conflicts } = await planUpload(
    manifest,
    files,
    bucket(stored(files)),
  );
  expect({ plan, conflicts }).toEqual({ plan: [], conflicts: [] });
});

test("missing headers are set again on the same bytes", async () => {
  const { plan } = await planUpload(
    manifest,
    files,
    bucket(stored(files), false),
  );
  expect(new Set(plan.map((step) => step.action))).toEqual(
    new Set(["headers"]),
  );
  expect(plan).toHaveLength(files.length);
});

test("a picture with different bytes stops the upload", async () => {
  const { conflicts } = await planUpload(
    manifest,
    files,
    bucket({
      ...stored(files),
      [keyFor("row.png")]: bytes("edited"),
    }),
  );
  expect(conflicts).toEqual([
    "fitness/exercise-guides/row.png holds different bytes",
  ]);
});

test("the manifest may gain files but never lose one", async () => {
  const older: Manifest = { pictures: manifest.pictures, encoded: {} };
  const grows = await planUpload(
    manifest,
    files,
    bucket({
      ...stored(files),
      [keyFor("manifest.json")]: bytes(manifestText(older)),
    }),
  );
  expect(grows.plan.map((step) => [step.path, step.action])).toEqual([
    ["manifest.json", "update"],
  ]);
  const shrinks = await planUpload(
    older,
    [
      ...Object.entries(pictures),
      ["manifest.json", bytes(manifestText(older))],
    ],
    bucket(stored(files)),
  );
  expect(shrinks.conflicts).toEqual([
    "fitness/exercise-guides/manifest.json lists row-aaaaaaaaaa.avif, thumbs/row-aaaaaaaaaa.avif, which this checkout's manifest doesn't. Upload from current main.",
  ]);
});

test("sheets and thumbnails encode as AVIF at the sizes the apps show", async () => {
  const sheet = await sharp({
    create: { width: 1024, height: 1536, channels: 3, background: "#2050e0" },
  })
    .png()
    .toBuffer();
  const encodedSheet = await sharp(await encodeSheet(sheet)).metadata();
  expect([
    encodedSheet.format,
    encodedSheet.width,
    encodedSheet.height,
  ]).toEqual(["heif", 1024, 1536]);
  for (const [top, height] of [
    [undefined, undefined],
    [500, 300],
  ]) {
    const thumb = await sharp(
      await encodeThumbnail(sheet, top, height),
    ).metadata();
    expect([thumb.width, thumb.height]).toEqual([512, 206]);
  }
});

test("updates name the ETag they replace, and new files none", async () => {
  const older: Manifest = { pictures: manifest.pictures, encoded: {} };
  const objects = stored(files);
  objects[keyFor("manifest.json")] = bytes(manifestText(older));
  delete objects[keyFor("row-aaaaaaaaaa.avif")];
  const { plan } = await planUpload(manifest, files, bucket(objects));
  const md5 = createHash("md5")
    .update(bytes(manifestText(older)))
    .digest("hex");
  expect(plan.map(({ path, action, etag }) => [path, action, etag])).toEqual([
    ["row-aaaaaaaaaa.avif", "add", undefined],
    ["manifest.json", "update", `"${md5}"`],
  ]);
});

test("an unreadable or invalid bucket manifest stops the upload", async () => {
  const objects = {
    ...stored(files),
    [keyFor("manifest.json")]: bytes("<html>"),
  };
  const invalid = await planUpload(manifest, files, bucket(objects));
  expect(invalid.conflicts).toEqual([
    "fitness/exercise-guides/manifest.json is invalid: it isn't JSON",
  ]);
  const unreadable = bucket(objects);
  unreadable.read = async () => {
    throw new Error("HTTP 503");
  };
  await expect(planUpload(manifest, files, unreadable)).rejects.toThrow(
    "HTTP 503",
  );
});

test("an AVIF copy must match the sheet it was made from", async () => {
  const sheet = (colour: string) =>
    sharp({
      create: { width: 1024, height: 1536, channels: 3, background: colour },
    })
      .png()
      .toBuffer();
  const blue = await sheet("#2050e0");
  const white = await sheet("#ffffff");
  expect(await encodedProblem(blue, await encodeSheet(blue), "sheet")).toBe(
    undefined,
  );
  expect(
    await encodedProblem(blue, await encodeThumbnail(blue), "thumbnail"),
  ).toBe(undefined);
  expect(await encodedProblem(blue, await encodeSheet(white), "sheet")).toMatch(
    /^differs from its original/,
  );
  expect(await encodedProblem(blue, await encodeThumbnail(blue), "sheet")).toBe(
    "is 512 × 206, not 1024 × 1536",
  );
  expect(await encodedProblem(blue, blue, "sheet")).toBe("isn't an AVIF image");
  expect(await encodedProblem(blue, bytes("text"), "sheet")).toBe(
    "isn't an image",
  );
});
