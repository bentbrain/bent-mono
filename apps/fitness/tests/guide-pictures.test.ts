import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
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
  bucketPicture,
  restore,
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

test("the bucket's manifest gains this checkout's files and keeps its own", async () => {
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
  // Pictures uploaded from another change stay listed.
  const other: Manifest = {
    pictures: { ...older.pictures, "squat-bbbbbbbbbb.png": sha256("squat") },
    encoded: {},
  };
  const merged = await planUpload(
    manifest,
    files,
    bucket({
      ...stored(files),
      [keyFor("manifest.json")]: bytes(manifestText(other)),
    }),
  );
  expect(merged.conflicts).toEqual([]);
  expect(merged.plan.map((step) => step.bytes.toString())).toEqual([
    manifestText({ pictures: other.pictures, encoded: manifest.encoded }),
  ]);
  // A checkout that lists fewer files leaves the bucket's manifest alone.
  const behind = await planUpload(
    older,
    [
      ...Object.entries(pictures),
      ["manifest.json", bytes(manifestText(older))],
    ],
    bucket(stored(files)),
  );
  expect(behind).toEqual({ plan: [], conflicts: [] });
});

test("a manifest that lists a file with other bytes stops the upload", async () => {
  const edited: Manifest = {
    pictures: { ...manifest.pictures, "row.png": sha256("edited") },
    encoded: manifest.encoded,
  };
  const { conflicts } = await planUpload(
    manifest,
    files,
    bucket({
      ...stored(files),
      [keyFor("manifest.json")]: bytes(manifestText(edited)),
    }),
  );
  expect(conflicts).toEqual([
    "fitness/exercise-guides/manifest.json lists row.png with other bytes than this checkout's manifest",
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

test("an AVIF copy must match the original it was made from", async () => {
  const picture = (colour: string, width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: colour } });
  const blue = await picture("#2050e0", 1024, 1536).png().toBuffer();
  const white = await picture("#ffffff", 1024, 1536).png().toBuffer();
  // A thumbnail is checked against its JPEG.
  const blueThumb = await picture("#2050e0", 512, 206).jpeg().toBuffer();
  const whiteThumb = await picture("#ffffff", 512, 206).jpeg().toBuffer();
  expect(await encodedProblem(blue, await encodeSheet(blue), "sheet")).toBe(
    undefined,
  );
  expect(
    await encodedProblem(blueThumb, await encodeThumbnail(blue), "thumbnail"),
  ).toBe(undefined);
  expect(await encodedProblem(blue, await encodeSheet(white), "sheet")).toMatch(
    /^differs from its original/,
  );
  expect(
    await encodedProblem(whiteThumb, await encodeThumbnail(blue), "thumbnail"),
  ).toMatch(/^differs from its original/);
  expect(
    await encodedProblem(blue, await encodeThumbnail(blue), "thumbnail"),
  ).toBe("isn't the size of its original");
  expect(await encodedProblem(blue, await encodeThumbnail(blue), "sheet")).toBe(
    "is 512 × 206, not 1024 × 1536",
  );
  expect(await encodedProblem(blue, blue, "sheet")).toBe("isn't an AVIF image");
  expect(await encodedProblem(blue, bytes("text"), "sheet")).toBe(
    "isn't an image",
  );
});

test("restore leaves AVIF copies that neither source has for encode", async () => {
  const folder = await mkdtemp(join(tmpdir(), "guide-restore-"));
  const url = pathToFileURL(`${folder}/`);
  try {
    // An empty bucket, as before the first upload.
    const missing = await restore("8069a5bd", {
      manifest,
      folder: url,
      fromGit: (_, path) => pictures[path as keyof typeof pictures],
      fromBucket: async () => undefined,
    });
    expect(missing.sort()).toEqual(Object.keys(encoded).sort());
    for (const [path, file] of Object.entries(pictures))
      expect(await readFile(join(folder, path))).toEqual(file);
    // An original missing from both still stops the restore.
    await expect(
      restore(undefined, {
        manifest: {
          pictures: { ...manifest.pictures, "absent.png": sha256(bytes("x")) },
          encoded: {},
        },
        folder: url,
        fromBucket: async () => undefined,
      }),
    ).rejects.toThrow("the bucket has absent.png");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("only a missing object reads as missing; other bucket failures stop the restore", async () => {
  const answer = (status: number) => async () =>
    new Response(status === 200 ? "row sheet" : "", { status });
  expect(
    await bucketPicture("row-aaaaaaaaaa.avif", answer(404)),
  ).toBeUndefined();
  expect(
    (await bucketPicture("row-aaaaaaaaaa.avif", answer(200)))?.toString(),
  ).toBe("row sheet");
  await expect(
    bucketPicture("row-aaaaaaaaaa.avif", answer(503)),
  ).rejects.toThrow("row-aaaaaaaaaa.avif answered HTTP 503.");
});

test("restores running at the same time both finish and leave no temporary files", async () => {
  const folder = await mkdtemp(join(tmpdir(), "guide-restore-"));
  const url = pathToFileURL(`${folder}/`);
  const sheet = bytes("row sheet");
  const listed: Manifest = {
    pictures: { "row-aaaaaaaaaa.png": sha256(sheet) },
    encoded: {},
  };
  const both = Promise.withResolvers<void>();
  let waiting = 2;
  const fromBucket = async () => {
    // Each download returns only once both restores have started one.
    if (--waiting === 0) both.resolve();
    await both.promise;
    return sheet;
  };
  try {
    await Promise.all([
      restore(undefined, { manifest: listed, folder: url, fromBucket }),
      restore(undefined, { manifest: listed, folder: url, fromBucket }),
    ]);
    expect(await readFile(join(folder, "row-aaaaaaaaaa.png"), "utf8")).toBe(
      "row sheet",
    );
    expect(await readdir(folder)).toEqual(["row-aaaaaaaaaa.png"]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("restore writes a file whose name is near the filesystem's limit", async () => {
  const folder = await mkdtemp(join(tmpdir(), "guide-restore-"));
  const sheet = bytes("row sheet");
  // 220 bytes: a temporary name built by extending it would pass 255.
  const name = `${"r".repeat(205)}-aaaaaaaaaa.png`;
  try {
    await restore(undefined, {
      manifest: { pictures: { [name]: sha256(sheet) }, encoded: {} },
      folder: pathToFileURL(`${folder}/`),
      fromBucket: async () => sheet,
    });
    expect(await readdir(folder)).toEqual([name]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("restore never replaces a file that appears during a download", async () => {
  const folder = await mkdtemp(join(tmpdir(), "guide-restore-"));
  const url = pathToFileURL(`${folder}/`);
  const sheet = bytes("row sheet");
  const listed: Manifest = {
    pictures: { "row-aaaaaaaaaa.png": sha256(sheet) },
    encoded: {},
  };
  const target = join(folder, "row-aaaaaaaaaa.png");
  try {
    // Another restore writes the same bytes meanwhile: they're kept.
    await restore(undefined, {
      manifest: listed,
      folder: url,
      fromBucket: async () => {
        await writeFile(target, sheet);
        return sheet;
      },
    });
    expect(await readFile(target, "utf8")).toBe("row sheet");
    await rm(target);
    // Something else appears meanwhile: the restore stops and keeps it.
    await expect(
      restore(undefined, {
        manifest: listed,
        folder: url,
        fromBucket: async () => {
          await writeFile(target, "someone else's file");
          return sheet;
        },
      }),
    ).rejects.toThrow("appeared with other bytes meanwhile");
    expect(await readFile(target, "utf8")).toBe("someone else's file");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
