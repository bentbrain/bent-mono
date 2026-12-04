/**
 * Keeps the asset bucket's guide pictures in step with the manifest,
 * `public/exercise-guides/manifest.json`. The files live in the bucket and in
 * a local folder, never in Git (see scripts/guide-assets.ts).
 *
 *   bun scripts/guide-pictures.ts restore [--from-git <revision>]
 *       fill the local folder with every file the manifest lists, from a Git
 *       revision that still has the PNG and JPEG files in
 *       public/exercise-guides, or else from the bucket
 *   bun scripts/guide-pictures.ts encode
 *       write the AVIF copies of any sheet and thumbnail the manifest lists
 *       without them, and add them to the manifest
 *   bun scripts/guide-pictures.ts upload [--dry-run]
 *       upload the files the bucket lacks, then the manifest. --dry-run lists
 *       the changes without making them
 *
 * The local folder is FITNESS_GUIDE_PICTURES, by default `pictures` in
 * FITNESS_GUIDE_WORK (~/.cache/bent-fitness-guides). Every file read from it,
 * from Git or from the bucket must match the manifest's hash.
 *
 * Uploading reads the bucket's S3 credentials from the environment:
 * FITNESS_ASSETS_R2_ACCOUNT_ID, FITNESS_ASSETS_R2_ACCESS_KEY_ID and
 * FITNESS_ASSETS_R2_SECRET_ACCESS_KEY, with FITNESS_ASSETS_R2_BUCKET naming
 * the bucket (bent-fitness-assets by default). A picture's bytes never
 * change, so an upload that would replace different bytes stops before
 * writing anything.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import {
  allPictures,
  cacheControl,
  contentType,
  manifestFile,
  parseManifest,
  picturesUrl,
  readManifest,
  sha256,
} from "./guide-assets";
import type { Manifest, Pictures } from "./guide-assets";
import {
  illustrationFiles,
  picturesDirectory,
  readCommittedSource,
  readIfPresent,
  withInstallLock,
} from "./guide-source";

/**
 * AVIF at quality 70 with full-resolution colour: about 5% of the PNG's
 * size, with the labels and the blue clothing and arrows as sharp as the
 * original at 200%.
 */
const avif = { quality: 70, effort: 6, chromaSubsampling: "4:4:4" } as const;

/** The AVIF copy of a 1024 × 1536 sheet. */
export function encodeSheet(png: Buffer) {
  return sharp(png).avif(avif).toBuffer();
}

/**
 * Row 2 of the sheet, from `top` and `height` pixels tall, at 512 pixels
 * wide and padded with white to 512 × 206, as scripts/guides.ts crops the
 * JPEG thumbnail.
 */
function thumbnailOf(png: Buffer, top = 590, height = 412) {
  const scaled = Math.round(height / 4) * 2;
  const pad = 206 - scaled;
  return sharp(png)
    .extract({ left: 0, top, width: 1024, height })
    .resize(512, scaled)
    .extend({
      top: Math.floor(pad / 2),
      bottom: pad - Math.floor(pad / 2),
      background: "#ffffff",
    });
}

/** The AVIF thumbnail, cropped from the sheet as `thumbnailOf` describes. */
export function encodeThumbnail(png: Buffer, top?: number, height?: number) {
  return thumbnailOf(png, top, height).avif(avif).toBuffer();
}

/**
 * Why `encoded` isn't a faithful AVIF copy of the sheet `png` or of its
 * thumbnail, or undefined when it is: it must decode as AVIF at the right
 * size, and match the sheet, or its lossless thumbnail crop, to within the
 * encoder's loss.
 */
export async function encodedProblem(
  png: Buffer,
  encoded: Buffer,
  kind: "sheet" | "thumbnail",
  top?: number,
  height?: number,
) {
  const [width, tall] = kind === "sheet" ? [1024, 1536] : [512, 206];
  let decoded: Buffer;
  try {
    const metadata = await sharp(encoded).metadata();
    if (metadata.format !== "heif" || metadata.compression !== "av1")
      return "isn't an AVIF image";
    if (metadata.width !== width || metadata.height !== tall)
      return `is ${metadata.width} × ${metadata.height}, not ${width} × ${tall}`;
    decoded = await sharp(encoded).removeAlpha().raw().toBuffer();
  } catch {
    return "isn't an image";
  }
  const original = await (
    kind === "sheet" ? sharp(png) : thumbnailOf(png, top, height)
  )
    .removeAlpha()
    .raw()
    .toBuffer();
  if (original.length !== decoded.length)
    return "doesn't have the original's colour channels";
  let total = 0;
  let far = 0;
  for (let index = 0; index < original.length; index++) {
    const difference = Math.abs((original[index] ?? 0) - (decoded[index] ?? 0));
    total += difference;
    if (difference > 64) far++;
  }
  const mean = total / original.length;
  return mean > 2 || far / original.length > 0.001
    ? `differs from its original (mean error ${mean.toFixed(2)})`
    : undefined;
}

/** Sorted by path, as the manifest keeps them. */
export const sortedPictures = (pictures: Pictures) =>
  Object.fromEntries(
    Object.entries(pictures).sort(([a], [b]) => a.localeCompare(b)),
  );

/** The manifest file's contents for `manifest`. */
export function manifestText(manifest: Manifest) {
  return `${JSON.stringify(
    {
      pictures: sortedPictures(manifest.pictures),
      encoded: sortedPictures(manifest.encoded),
    },
    null,
    2,
  )}\n`;
}

const local = (path: string) => new URL(path, picturesDirectory);

/** A file from the local folder, which must match `hash`. */
function localPicture(path: string, hash: string) {
  const bytes = readIfPresent(local(path));
  if (!bytes)
    throw new Error(
      `${fileURLToPath(local(path))} is missing. Run \`bun scripts/guide-pictures.ts restore\` first.`,
    );
  if (sha256(bytes) !== hash)
    throw new Error(
      `${fileURLToPath(local(path))} doesn't match the manifest. Move it aside and run restore.`,
    );
  return bytes;
}

/** Writes a file into the local folder through a temporary name. */
export function writePicture(path: string, bytes: Buffer) {
  const target = fileURLToPath(local(path));
  mkdirSync(dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.new`;
  writeFileSync(temporary, bytes);
  renameSync(temporary, target);
}

function fromGit(revision: string, path: string) {
  const result = spawnSync(
    "git",
    ["show", `${revision}:apps/fitness/public/exercise-guides/${path}`],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  return result.status === 0 ? result.stdout : undefined;
}

async function fromBucket(path: string) {
  const response = await fetch(new URL(path, picturesUrl), {
    redirect: "error",
  });
  if (!response.ok) return undefined;
  return Buffer.from(await response.arrayBuffer());
}

async function restore(revision: string | undefined) {
  if (revision !== undefined && !/^[A-Za-z0-9][\w./-]*$/.test(revision))
    throw new Error(`${revision} is not a Git revision.`);
  const manifest = readManifest();
  let copied = 0;
  for (const [path, hash] of Object.entries(allPictures(manifest))) {
    const present = readIfPresent(local(path));
    if (present && sha256(present) === hash) continue;
    if (present)
      throw new Error(
        `${fileURLToPath(local(path))} doesn't match the manifest. Move it aside first.`,
      );
    const fromRevision =
      revision === undefined ? undefined : fromGit(revision, path);
    const bytes =
      fromRevision && sha256(fromRevision) === hash
        ? fromRevision
        : await fromBucket(path);
    if (!bytes || sha256(bytes) !== hash)
      throw new Error(
        `Neither ${revision ? `Git revision ${revision} nor ` : ""}the bucket has ${path} as the manifest lists it.`,
      );
    writePicture(path, bytes);
    copied++;
  }
  console.log(
    `${fileURLToPath(picturesDirectory)} has all ${Object.keys(allPictures(manifest)).length} listed files; ${copied} were copied now.`,
  );
}

/** The sheet an encoded copy was made from, and its source record's crop. */
function originalOf(path: string) {
  const match = /^(thumbs\/)?([a-z0-9-]+)-([0-9a-f]{10})\.avif$/.exec(path);
  if (!match?.[2] || !match[3]) throw new Error(`${path} isn't an AVIF copy.`);
  const source = readCommittedSource(match[2]);
  return {
    sheet: illustrationFiles(match[2], match[3]).sheet,
    kind: match[1] ? ("thumbnail" as const) : ("sheet" as const),
    top: source.thumbTop,
    height: source.thumbHeight,
  };
}

/** Requires `bytes` to be a faithful AVIF copy of the original it names. */
async function checkEncoded(path: string, bytes: Buffer, png: Buffer) {
  const { kind, top, height } = originalOf(path);
  const problem = await encodedProblem(png, bytes, kind, top, height);
  if (problem) throw new Error(`${path} ${problem}.`);
}

async function encode() {
  const manifest = readManifest();
  const added: Pictures = {};
  for (const [sheet, sheetHash] of Object.entries(manifest.pictures)) {
    const match = /^([a-z0-9-]+)-([0-9a-f]{10})\.png$/.exec(sheet);
    if (!match?.[1] || !match[2]) continue;
    const files = illustrationFiles(match[1], match[2]);
    if (!manifest.pictures[files.thumbnail])
      throw new Error(`The manifest lists ${sheet} without its thumbnail.`);
    const png = localPicture(sheet, sheetHash);
    for (const path of [files.encodedSheet, files.encodedThumbnail]) {
      const listed = manifest.encoded[path];
      const present = readIfPresent(local(path));
      if (listed && present && sha256(present) === listed) continue;
      const { kind, top, height } = originalOf(path);
      const bytes = await (kind === "sheet"
        ? encodeSheet(png)
        : encodeThumbnail(png, top, height));
      if (listed && sha256(bytes) !== listed)
        throw new Error(
          `Encoding ${path} again gave different bytes. Run restore to copy the listed file from the bucket.`,
        );
      // A file an interrupted run wrote is reused when it matches.
      if (present && sha256(present) !== sha256(bytes))
        throw new Error(
          `${fileURLToPath(local(path))} doesn't match a new encoding. Move it aside first.`,
        );
      await checkEncoded(path, bytes, png);
      if (!present) writePicture(path, bytes);
      if (!listed) added[path] = sha256(bytes);
    }
  }
  if (!Object.keys(added).length) {
    console.log("Every sheet and thumbnail has its AVIF copy.");
    return;
  }
  // The manifest changes under the install lock, from its current contents,
  // so an install that ran meanwhile keeps its entries.
  await withInstallLock(() => {
    const current = readManifest();
    for (const [path, hash] of Object.entries(added))
      if (current.encoded[path] && current.encoded[path] !== hash)
        throw new Error(`${path} was listed with other bytes meanwhile.`);
    writeFileSync(
      manifestFile,
      manifestText({
        pictures: current.pictures,
        encoded: { ...current.encoded, ...added },
      }),
    );
  });
  console.log(`Encoded and listed ${Object.keys(added).length} files.`);
}

function bucketSettings() {
  const read = (name: string, pattern: RegExp) => {
    const value = process.env[name];
    if (!value || !pattern.test(value))
      throw new Error(`Set ${name} to upload guide pictures.`);
    return value;
  };
  const account = read("FITNESS_ASSETS_R2_ACCOUNT_ID", /^[0-9a-f]{32}$/);
  return {
    endpoint: `https://${account}.r2.cloudflarestorage.com`,
    accessKeyId: read("FITNESS_ASSETS_R2_ACCESS_KEY_ID", /^\S+$/),
    secretAccessKey: read("FITNESS_ASSETS_R2_SECRET_ACCESS_KEY", /^\S+$/),
    bucket:
      process.env.FITNESS_ASSETS_R2_BUCKET === undefined
        ? "bent-fitness-assets"
        : read("FITNESS_ASSETS_R2_BUCKET", /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/),
  };
}

/** The bucket key for a file under the pictures URL. */
export const keyFor = (path: string) =>
  decodeURIComponent(new URL(path, picturesUrl).pathname.slice(1));

type Action = "add" | "update" | "headers";
/** What the bucket holds at a key. */
export type Stored = {
  etag?: string;
  contentType?: string;
  cacheControl?: string;
};
export type Bucket = {
  /** The object at `key`, or undefined when there is none. */
  stat(key: string): Promise<Stored | undefined>;
  read(key: string): Promise<Buffer>;
};
/**
 * Each upload, with the ETag the bucket held when it was planned, so the
 * write fails if the object changed since. A new object has none.
 */
export type Upload = {
  path: string;
  bytes: Buffer;
  action: Action;
  etag?: string;
}[];

/**
 * The uploads that bring `bucket` in step with `files` (manifest path →
 * bytes, the manifest last), and the conflicts that stop any upload: a
 * picture whose stored bytes differ, or a stored manifest that is invalid
 * or lists a file `manifest` doesn't. Errors reading the bucket stop the
 * plan.
 */
export async function planUpload(
  manifest: Manifest,
  files: [string, Buffer][],
  bucket: Bucket,
) {
  const plan: Upload = [];
  const conflicts: string[] = [];
  for (const [path, bytes] of files) {
    const key = keyFor(path);
    const head = await bucket.stat(key);
    if (!head) {
      plan.push({ path, bytes, action: "add" });
      continue;
    }
    // A single-part upload's ETag is the MD5 of its bytes.
    const etag = head.etag?.replaceAll('"', "") ?? "";
    const same = /^[0-9a-f]{32}$/.test(etag)
      ? etag === createHash("md5").update(bytes).digest("hex")
      : sha256(await bucket.read(key)) === sha256(bytes);
    if (same) {
      if (
        head.contentType !== contentType(path) ||
        head.cacheControl !== cacheControl(path)
      )
        plan.push({ path, bytes, action: "headers", etag: head.etag });
      continue;
    }
    if (path !== "manifest.json") {
      conflicts.push(`${key} holds different bytes`);
      continue;
    }
    // The bucket's manifest may only gain files.
    const text = (await bucket.read(key)).toString("utf8");
    let current: Manifest | string;
    try {
      current = parseManifest(JSON.parse(text));
    } catch {
      current = "it isn't JSON";
    }
    if (typeof current === "string") {
      conflicts.push(`${key} is invalid: ${current}`);
      continue;
    }
    const listed = allPictures(manifest);
    const previous = allPictures(current);
    const dropped = Object.keys(previous).filter(
      (file) => listed[file] !== previous[file],
    );
    if (dropped.length)
      conflicts.push(
        `${key} lists ${dropped.join(", ")}, which this checkout's manifest doesn't. Upload from current main.`,
      );
    else plan.push({ path, bytes, action: "update", etag: head.etag });
  }
  return { plan, conflicts };
}

async function upload(dryRun: boolean) {
  // One read of the manifest decides the files and is the manifest uploaded.
  const manifestBytes = readFileSync(manifestFile);
  const manifest = parseManifest(JSON.parse(manifestBytes.toString("utf8")));
  if (typeof manifest === "string")
    throw new Error(`The manifest is invalid: ${manifest}`);
  // Pictures first and the manifest last, so the bucket's manifest never
  // lists a file it doesn't serve.
  const files: [string, Buffer][] = [
    ...Object.entries(allPictures(manifest))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, hash]): [string, Buffer] => [
        path,
        localPicture(path, hash),
      ]),
    ["manifest.json", manifestBytes],
  ];
  const byPath = new Map(files);
  for (const path of Object.keys(manifest.encoded)) {
    const { sheet } = originalOf(path);
    const png = byPath.get(sheet);
    if (!png) throw new Error(`The manifest lists ${path} without ${sheet}.`);
    await checkEncoded(path, byPath.get(path) ?? Buffer.alloc(0), png);
  }
  const settings = bucketSettings();
  const {
    GetObjectCommand,
    HeadObjectCommand,
    PutObjectCommand,
    S3Client,
    S3ServiceException,
  } = await import("@aws-sdk/client-s3");
  const client = new S3Client({
    region: "auto",
    endpoint: settings.endpoint,
    credentials: {
      accessKeyId: settings.accessKeyId,
      secretAccessKey: settings.secretAccessKey,
    },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  const bucket: Bucket = {
    async stat(key) {
      try {
        const head = await client.send(
          new HeadObjectCommand({ Bucket: settings.bucket, Key: key }),
        );
        return {
          etag: head.ETag,
          contentType: head.ContentType,
          cacheControl: head.CacheControl,
        };
      } catch (error) {
        if (
          (error as { $metadata?: { httpStatusCode?: number } }).$metadata
            ?.httpStatusCode === 404
        )
          return undefined;
        throw error;
      }
    },
    async read(key) {
      const object = await client.send(
        new GetObjectCommand({ Bucket: settings.bucket, Key: key }),
      );
      return Buffer.from((await object.Body?.transformToByteArray()) ?? []);
    },
  };
  const { plan, conflicts } = await planUpload(manifest, files, bucket);
  if (conflicts.length)
    throw new Error(
      `Nothing was uploaded. Guide pictures never change, and the bucket differs:\n${conflicts.map((line) => `- ${line}`).join("\n")}`,
    );
  const label = { add: "add", update: "update", headers: "set headers on" };
  for (const step of plan)
    console.log(`${label[step.action]} ${keyFor(step.path)}`);
  const unchanged = files.length - plan.length;
  if (dryRun) {
    console.log(
      `${plan.length} changes to make; ${unchanged} files are up to date. Nothing was uploaded.`,
    );
    return;
  }
  for (const step of plan)
    try {
      await client.send(
        new PutObjectCommand({
          Bucket: settings.bucket,
          Key: keyFor(step.path),
          Body: step.bytes,
          ContentType: contentType(step.path),
          CacheControl: cacheControl(step.path),
          ContentMD5: createHash("md5").update(step.bytes).digest("base64"),
          // Write only over the object the plan saw.
          ...(step.etag ? { IfMatch: step.etag } : { IfNoneMatch: "*" }),
        }),
      );
    } catch (error) {
      if (
        error instanceof S3ServiceException &&
        error.$metadata.httpStatusCode === 412
      )
        throw new Error(
          `${keyFor(step.path)} changed in the bucket during this upload. Run upload again to plan from the bucket as it is now.`,
        );
      throw error;
    }
  console.log(
    `Uploaded ${plan.length} files; ${unchanged} were up to date. After releasing the website, run \`node apps/fitness/scripts/check-guide-assets.ts https://fitness.bent.build\`.`,
  );
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  const flag = (name: string) => {
    const index = rest.indexOf(name);
    if (index === -1) return undefined;
    const value = rest[index + 1];
    if (value === undefined || value.startsWith("--"))
      throw new Error(`${name} needs a value.`);
    return value;
  };
  if (command === "restore") await restore(flag("--from-git"));
  else if (command === "encode") await encode();
  else if (command === "upload") await upload(rest.includes("--dry-run"));
  else
    throw new Error(
      "Run restore [--from-git <revision>], encode or upload [--dry-run].",
    );
}
