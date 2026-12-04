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
import { createHash, randomUUID } from "node:crypto";
import {
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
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
import { guides } from "@bent/fitness-contracts/guides";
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
 * Why `encoded` isn't a faithful AVIF copy of `original`, the revision's PNG
 * sheet or JPEG thumbnail, or undefined when it is: it must decode as AVIF
 * at the original's size and match it to within the encoders' loss. Each
 * revision's own originals stay listed, so the check doesn't depend on the
 * source record's current crop.
 */
export async function encodedProblem(
  original: Buffer,
  encoded: Buffer,
  kind: "sheet" | "thumbnail",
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
  const reference = await sharp(original).removeAlpha().raw().toBuffer();
  if (reference.length !== decoded.length)
    return "isn't the size of its original";
  let total = 0;
  let far = 0;
  for (let index = 0; index < reference.length; index++) {
    const difference = Math.abs(
      (reference[index] ?? 0) - (decoded[index] ?? 0),
    );
    total += difference;
    if (difference > 64) far++;
  }
  const mean = total / reference.length;
  // A thumbnail is compared with the JPEG, which has its own loss and scaler.
  const limit = kind === "sheet" ? 2 : 4;
  return mean > limit || far / reference.length > 0.001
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

const local = (path: string, folder: URL = picturesDirectory) =>
  new URL(path, folder);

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

/**
 * The file `path` names in `folder`, and a temporary file beside it that no
 * other write uses, even one running at the same time in this process. Its
 * name has a fixed length, so it fits wherever the file's own name does.
 */
function pictureTarget(path: string, folder: URL) {
  const target = fileURLToPath(local(path, folder));
  mkdirSync(dirname(target), { recursive: true });
  return { target, temporary: join(dirname(target), `.${randomUUID()}.new`) };
}

/**
 * Writes a file into the local folder only if nothing is there yet, through a
 * temporary name. A file already there must hold the same bytes.
 */
function createPicture(
  path: string,
  bytes: Buffer,
  folder: URL = picturesDirectory,
) {
  const { target, temporary } = pictureTarget(path, folder);
  try {
    writeFileSync(temporary, bytes);
    placePicture(target, temporary, bytes);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/**
 * `createPicture` for a file restored from Git or the bucket. `restore` calls
 * it only for bytes that match the manifest's SHA-256.
 */
async function restorePicture(path: string, bytes: Buffer, folder: URL) {
  const { target, temporary } = pictureTarget(path, folder);
  try {
    await Bun.write(temporary, bytes);
    placePicture(target, temporary, bytes);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** Gives `temporary` its final name `target` unless a file is already there. */
function placePicture(target: string, temporary: string, bytes: Buffer) {
  try {
    linkSync(temporary, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (sha256(readFileSync(target)) !== sha256(bytes))
      throw new Error(
        `${target} appeared with other bytes meanwhile. Move it aside first.`,
      );
  }
}

function gitPicture(revision: string, path: string) {
  const result = spawnSync(
    "git",
    ["show", `${revision}:apps/fitness/public/exercise-guides/${path}`],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  return result.status === 0 ? result.stdout : undefined;
}

/**
 * A picture from the bucket, or undefined when the bucket doesn't have it
 * (HTTP 404). Any other failure stops the restore with its status, so an
 * outage never reads as missing files.
 */
export async function bucketPicture(
  path: string,
  fetcher: (url: URL, init: RequestInit) => Promise<Response> = fetch,
) {
  const url = new URL(path, picturesUrl);
  const response = await fetcher(url, { redirect: "error" });
  if (response.status === 404) return undefined;
  if (!response.ok)
    throw new Error(`${url.href} answered HTTP ${response.status}.`);
  return Buffer.from(await response.arrayBuffer());
}

/** Where `restore` reads pictures from, and the folder it fills. */
export type RestoreSources = {
  manifest?: Manifest;
  folder?: URL;
  fromGit?: (revision: string, path: string) => Buffer | undefined;
  fromBucket?: (path: string) => Promise<Buffer | undefined>;
};

/**
 * Copies every listed file the local folder lacks from Git `revision` or the
 * bucket. A file is only ever created: one that appears during a download
 * must hold the same bytes, or the restore stops. An AVIF copy that neither
 * has, as before the first upload, is left for `encode`, which makes the
 * same bytes from its original. Returns those copies.
 */
export async function restore(
  revision: string | undefined,
  {
    manifest = readManifest(),
    folder = picturesDirectory,
    fromGit = gitPicture,
    fromBucket = bucketPicture,
  }: RestoreSources = {},
) {
  if (revision !== undefined && !/^[A-Za-z0-9][\w./-]*$/.test(revision))
    throw new Error(`${revision} is not a Git revision.`);
  let copied = 0;
  const toEncode: string[] = [];
  for (const [path, hash] of Object.entries(allPictures(manifest))) {
    const present = readIfPresent(local(path, folder));
    if (present && sha256(present) === hash) continue;
    if (present)
      throw new Error(
        `${fileURLToPath(local(path, folder))} doesn't match the manifest. Move it aside first.`,
      );
    const fromRevision =
      revision === undefined ? undefined : fromGit(revision, path);
    const bytes =
      fromRevision && sha256(fromRevision) === hash
        ? fromRevision
        : await fromBucket(path);
    if (!bytes && path in manifest.encoded) {
      toEncode.push(path);
      continue;
    }
    if (!bytes || sha256(bytes) !== hash)
      throw new Error(
        `Neither ${revision ? `Git revision ${revision} nor ` : ""}the bucket has ${path} as the manifest lists it.`,
      );
    await restorePicture(path, bytes, folder);
    copied++;
  }
  const listed = Object.keys(allPictures(manifest)).length;
  console.log(
    toEncode.length
      ? `${fileURLToPath(folder)} has ${listed - toEncode.length} of ${listed} listed files; ${copied} were copied now. Run encode to make the ${toEncode.length} AVIF copies that neither source has.`
      : `${fileURLToPath(folder)} has all ${listed} listed files; ${copied} were copied now.`,
  );
  return toEncode;
}

/** What an encoded copy was made from: the revision and its original. */
function originalOf(path: string) {
  const match = /^(thumbs\/)?([a-z0-9-]+)-([0-9a-f]{10})\.avif$/.exec(path);
  if (!match?.[2] || !match[3]) throw new Error(`${path} isn't an AVIF copy.`);
  const files = illustrationFiles(match[2], match[3]);
  const kind = match[1] ? ("thumbnail" as const) : ("sheet" as const);
  return {
    id: match[2],
    revision: match[3],
    kind,
    original: kind === "sheet" ? files.sheet : files.thumbnail,
  };
}

/** Requires `bytes` to be a faithful AVIF copy of `original`. */
async function checkEncoded(path: string, bytes: Buffer, original: Buffer) {
  const problem = await encodedProblem(original, bytes, originalOf(path).kind);
  if (problem) throw new Error(`${path} ${problem}.`);
}

/** Replaces the manifest through a temporary file, so it's never partial. */
export function writeManifest(manifest: Manifest) {
  const path = fileURLToPath(manifestFile);
  const temporary = `${path}.${process.pid}.new`;
  writeFileSync(temporary, manifestText(manifest));
  renameSync(temporary, path);
}

async function encode() {
  const manifest = readManifest();
  const added = new Map<string, Buffer>();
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
      const { id, revision, kind, original } = originalOf(path);
      // Only the current revision's crop is known; restore earlier ones.
      if (guides.find((guide) => guide.id === id)?.revision !== revision)
        throw new Error(
          `${path} is from an earlier revision. Run restore to copy it from the bucket.`,
        );
      const source = readCommittedSource(id);
      const bytes = await (kind === "sheet"
        ? encodeSheet(png)
        : encodeThumbnail(png, source.thumbTop, source.thumbHeight));
      if (listed && sha256(bytes) !== listed)
        throw new Error(
          `Encoding ${path} again gave different bytes. Run restore to copy the listed file from the bucket.`,
        );
      // A file an interrupted run wrote is reused when it matches.
      if (present && sha256(present) !== sha256(bytes))
        throw new Error(
          `${fileURLToPath(local(path))} doesn't match a new encoding. Move it aside first.`,
        );
      await checkEncoded(
        path,
        bytes,
        localPicture(original, manifest.pictures[original] ?? ""),
      );
      if (!present || !listed) added.set(path, bytes);
    }
  }
  if (!added.size) {
    console.log("Every sheet and thumbnail has its AVIF copy.");
    return;
  }
  // Files and the manifest change under the install lock, from the
  // manifest's current contents, so an install that ran meanwhile keeps its
  // files and entries. A file is only ever created, never replaced.
  await withInstallLock(() => {
    const current = readManifest();
    for (const [path, bytes] of added)
      if (current.encoded[path] && current.encoded[path] !== sha256(bytes))
        throw new Error(`${path} was listed with other bytes meanwhile.`);
    for (const [path, bytes] of added) createPicture(path, bytes);
    writeManifest({
      pictures: current.pictures,
      encoded: {
        ...current.encoded,
        ...Object.fromEntries(
          [...added].map(([path, bytes]) => [path, sha256(bytes)]),
        ),
      },
    });
  });
  const listed = [...added.keys()].filter((path) => !manifest.encoded[path]);
  console.log(
    `Wrote ${added.size} AVIF copies; ${listed.length} are newly listed in the manifest.`,
  );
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
 * or lists a file with another hash. The bucket's manifest keeps the files
 * it lists and gains `manifest`'s. Errors reading the bucket stop the plan.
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
    const headersMatch =
      head.contentType === contentType(path) &&
      head.cacheControl === cacheControl(path);
    if (same) {
      if (!headersMatch)
        plan.push({ path, bytes, action: "headers", etag: head.etag });
      continue;
    }
    if (path !== "manifest.json") {
      conflicts.push(`${key} holds different bytes`);
      continue;
    }
    // The bucket's manifest keeps every file it lists, such as pictures
    // uploaded from a change that isn't on main yet, and gains this
    // checkout's. A file listed in both must have the same hash.
    const stored = await bucket.read(key);
    let current: Manifest | string;
    try {
      current = parseManifest(JSON.parse(stored.toString("utf8")));
    } catch {
      current = "it isn't JSON";
    }
    if (typeof current === "string") {
      conflicts.push(`${key} is invalid: ${current}`);
      continue;
    }
    const previous = allPictures(current);
    const listed = allPictures(manifest);
    const differing = Object.keys(listed).filter(
      (file) => previous[file] !== undefined && previous[file] !== listed[file],
    );
    if (differing.length) {
      conflicts.push(
        `${key} lists ${differing.join(", ")} with other bytes than this checkout's manifest`,
      );
      continue;
    }
    if (Object.keys(listed).every((file) => previous[file] === listed[file])) {
      if (!headersMatch)
        plan.push({ path, bytes: stored, action: "headers", etag: head.etag });
      continue;
    }
    plan.push({
      path,
      bytes: Buffer.from(
        manifestText({
          pictures: { ...current.pictures, ...manifest.pictures },
          encoded: { ...current.encoded, ...manifest.encoded },
        }),
      ),
      action: "update",
      etag: head.etag,
    });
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
    const { original } = originalOf(path);
    const bytes = byPath.get(original);
    if (!bytes)
      throw new Error(`The manifest lists ${path} without ${original}.`);
    await checkEncoded(path, byPath.get(path) ?? Buffer.alloc(0), bytes);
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
