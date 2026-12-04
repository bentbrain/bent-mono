/**
 * Guide pictures as lists of paths and hashes, and the check that they are
 * served. `public/exercise-guides/manifest.json` lists every picture:
 *
 * - `pictures`: the PNG sheets and JPEG thumbnails as approved, including
 *   earlier revisions and the plain `<id>.png` files that released builds
 *   load from `https://fitness.bent.build/exercise-guides/<path>`. Fitness
 *   serves that path from the asset bucket (see vercel.json).
 * - `encoded`: the AVIF copy of each revision's sheet and thumbnail, which
 *   current builds of both apps load from the asset bucket.
 *
 * The bucket serves every file at `${picturesUrl}<path>`. Pictures are only
 * ever added: tests/guide-sources.test.ts fails when a change drops or
 * alters one that main's manifest lists, and releases ship only current main.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/** Picture path under the pictures folder → sha256 of its bytes. */
export type Pictures = Record<string, string>;
export type Manifest = { pictures: Pictures; encoded: Pictures };

/**
 * Where the bucket serves guide pictures. It matches `guidePicturesUrl` in
 * @bent/fitness-contracts/guides, which this file doesn't import so that
 * Node runs it without a build.
 */
export const picturesUrl = "https://assets.bent.build/fitness/exercise-guides/";
/** The committed manifest. */
export const manifestFile = new URL(
  "../public/exercise-guides/manifest.json",
  import.meta.url,
);

export const sha256 = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");

/**
 * The pictures Fitness served before the manifest existed: the plain sheets
 * and thumbnails that the earliest iPhone builds load. Every checkout keeps
 * them.
 */
export const legacyPictures: Pictures = {
  "bench.png":
    "cff5d019ac2c8ffa01525705d5cd95e15850bcba903e01cb92b508c94f4aa2a9",
  "curl.png":
    "b9c341b87eb88097d0d6a1f9b8f88b578ecc92900cc9fefd98330f8cdd17bbaa",
  "incline.png":
    "5099f5b849047c867b79abebb92c7144b2bb86e3bb1b74107c650eb7589315b1",
  "plank.png":
    "4ce930fdc3f3f7b9d94002c24f792494e0f9e9b2f03973facc3476a7c652973a",
  "press.png":
    "a99505253ac77449888912a1f8e35d9f50729d3ea642e5f103f257f6f017f24d",
  "raise.png":
    "801a1d62d196f87555689f6f3bb8cc6ab654ba5f12d3cb7bdee8c11c31e1c0a0",
  "rdl.png": "784d675abf6cf8a35345fce299fcb95c1eeb8ad3944ed4065925159054fc4fac",
  "row.png": "022223f9290a54a5075dc8808e2f2f5df65bf21e85bfe922be32cb74f6b756cb",
  "split.png":
    "26908cb1707282c6fb3965046305618b99db522abbff9eeac23fae5ee35b9622",
  "squat.png":
    "ca5f9db13f1209552e20d14194b04c33583ab79205157dcfa40caee024082750",
  "thumbs/bench.jpg":
    "533e91264bb5b9ad4fa5dba51d5517fde2b1309fecb825bc93e976ac84401707",
  "thumbs/curl.jpg":
    "b3ed9bc351ec8a451f56bb9bff9608e1afbf6a29cfbfe599cf268a5edf47b41d",
  "thumbs/incline.jpg":
    "c39de83b1d7e5c62c89d6b2d1baf3cd100108edfb9ae193fe10a69fd4e5507e5",
  "thumbs/plank.jpg":
    "d61f2006b99a8c00d8ecb32e9a62223cd20a41614b1bacbc89c06986c37d6084",
  "thumbs/press.jpg":
    "22ad655a21839db6b6cbebdce949619b1c14878474f20854a61aec3bdcbfe296",
  "thumbs/raise.jpg":
    "eb46f46c3e56e7eda2c885a01b2ccd4235213ed2d08c878a9a2ec72ff5b003fb",
  "thumbs/rdl.jpg":
    "140fa5e066a246a87130c1fa01db86c95af754cf408ee482ae83208c8167a030",
  "thumbs/row.jpg":
    "01b7ab74336cc74b742ccb5e9b949f9547d973d6d25e1ed1f1e1d69ddb6996e1",
  "thumbs/split.jpg":
    "8dfb96f8ed0b1e42c8cbe8da8d949b5a00c3d139518af0b282a395c6bee70013",
  "thumbs/squat.jpg":
    "e93a72ce5409a0dbdc69e0d34ccc33fba39ef012fe55d3f314c26e6735da902a",
};

const picturePath = /^(thumbs\/)?[a-z0-9]+(-[a-z0-9]+)*\.(png|jpg)$/;
const encodedPath = /^(thumbs\/)?[a-z0-9]+(-[a-z0-9]+)*-[0-9a-f]{10}\.avif$/;

function entriesOf(value: unknown, pattern: RegExp, name: string) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return `it has no ${name}`;
  for (const [path, hash] of Object.entries(value))
    if (
      !pattern.test(path) ||
      typeof hash !== "string" ||
      !/^[0-9a-f]{64}$/.test(hash)
    )
      return `${path} isn't a valid entry`;
  return value as Pictures;
}

/**
 * A manifest's pictures and encoded copies, or an error when it isn't a
 * valid manifest. Manifests from before the encoded copies have none.
 */
export function parseManifest(value: unknown): Manifest | string {
  const object = value && typeof value === "object" ? value : {};
  const pictures = entriesOf(
    "pictures" in object ? object.pictures : undefined,
    picturePath,
    "pictures",
  );
  if (typeof pictures === "string") return pictures;
  if (Object.keys(pictures).length === 0) return "it lists no pictures";
  const encoded =
    "encoded" in object
      ? entriesOf(object.encoded, encodedPath, "encoded copies")
      : {};
  if (typeof encoded === "string") return encoded;
  return { pictures, encoded };
}

/** The committed manifest; an invalid one is an error. */
export function readManifest(file: URL = manifestFile): Manifest {
  const parsed = parseManifest(JSON.parse(readFileSync(file, "utf8")));
  if (typeof parsed === "string")
    throw new Error(`${file.pathname} is invalid: ${parsed}`);
  return parsed;
}

/** Every file a manifest lists, path → hash. */
export const allPictures = (manifest: Manifest): Pictures => ({
  ...manifest.pictures,
  ...manifest.encoded,
});

/** The media type the bucket serves a file with. */
export function contentType(path: string) {
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".jpg")) return "image/jpeg";
  if (path.endsWith(".avif")) return "image/avif";
  if (path.endsWith(".json")) return "application/json";
  throw new Error(`${path} isn't a guide picture or the manifest.`);
}

/**
 * How long caches keep a file. A picture's bytes never change, so caches
 * keep it for a year; the manifest changes with each new revision.
 */
export function cacheControl(path: string) {
  return path === "manifest.json"
    ? "public, max-age=300"
    : "public, max-age=31536000, immutable";
}

/**
 * Whether `bytes` start as a file of `path`'s type does: a PNG signature, a
 * JPEG start-of-image marker, or an ISO media file of brand `avif`.
 */
export function hasSignature(path: string, bytes: Uint8Array) {
  const text = (start: number, end: number) =>
    String.fromCharCode(...bytes.subarray(start, end));
  if (path.endsWith(".png")) return text(0, 8) === "\x89PNG\r\n\x1a\n";
  if (path.endsWith(".jpg")) return bytes[0] === 0xff && bytes[1] === 0xd8;
  if (path.endsWith(".avif")) return text(4, 12) === "ftypavif";
  return false;
}

type Fetch = (url: URL, init: RequestInit) => Promise<Response>;
/** A Content-Type's media type, without parameters such as the charset. */
const mediaType = (type: string) => type.split(";")[0]?.trim().toLowerCase();

/**
 * How long one request, its body included, may take. A stalled response
 * fails with its URL rather than using up the release step's time.
 */
const requestTimeout = 30_000;
/**
 * How long the whole check may take, within the five minutes the iPhone
 * release gives its step. Files not checked by then are reported.
 */
const checkDeadline = 180_000;
/** How many pictures are fetched at once. */
const concurrency = 8;

const request = (headers: Headers, signal: AbortSignal): RequestInit => ({
  headers,
  redirect: "error",
  signal,
});

/** `work` applied to each item, at most `limit` at a time, in item order. */
async function mapLimited<T, R>(
  items: T[],
  limit: number,
  work: (item: T) => Promise<R>,
) {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  return results;
}

async function served(
  fetcher: Fetch,
  url: URL,
  headers: Headers,
  signal: AbortSignal,
) {
  try {
    const response = await fetcher(url, request(headers, signal));
    const bytes = new Uint8Array(await response.arrayBuffer());
    return response.ok
      ? { hash: sha256(bytes), bytes, headers: response.headers }
      : { error: `HTTP ${response.status}` };
  } catch (error) {
    return { error: String(error) };
  }
}

type Served = { manifest: Manifest; headers: Headers } | { error: string };

/** A served manifest, or why it isn't one. */
async function manifestAt(
  fetcher: Fetch,
  url: URL,
  headers: Headers,
  signal: AbortSignal,
): Promise<Served> {
  try {
    const response = await fetcher(url, request(headers, signal));
    if (!response.ok) return { error: `HTTP ${response.status}` };
    const parsed = parseManifest(await response.json());
    return typeof parsed === "string"
      ? { error: `invalid manifest: ${parsed}` }
      : { manifest: parsed, headers: response.headers };
  } catch (error) {
    return { error: String(error) };
  }
}

/**
 * The ways a served manifest differs from the committed one. A served
 * manifest may list files the checkout's doesn't, from a later upload or
 * release, but must list each of the checkout's with the same hash.
 */
function manifestFailures(label: string, served: Served, expected: Manifest) {
  if ("error" in served) return [`${label}: ${served.error}`];
  const listed = allPictures(served.manifest);
  return Object.entries(allPictures(expected))
    .filter(([path, hash]) => listed[path] !== hash)
    .map(([path]) => `${label}: ${path} isn't listed as it is here`);
}

/** The ways `headers` differ from the media type and cache lifetime of `path`. */
function headerProblems(label: string, path: string, headers: Headers) {
  const problems: string[] = [];
  const type = headers.get("content-type") ?? "none";
  if (mediaType(type) !== contentType(path))
    problems.push(`${label}: served as ${type}`);
  const cache = headers.get("cache-control") ?? "none";
  if (cache !== cacheControl(path))
    problems.push(`${label}: cached as ${cache}`);
  return problems;
}

/**
 * The problems with how guide pictures are served:
 *
 * - Fitness at `origin` serves a manifest listing every file in `manifest`
 *   with the same hash, and every picture byte for byte at
 *   /exercise-guides/<path>, the URLs released builds load.
 * - The bucket at `assets` serves the manifest and every file it lists byte
 *   for byte.
 * - Both serve each file with its media type and cache lifetime, and each
 *   picture starts as its type does.
 *
 * `headers` go only to Fitness, and redirects are refused, so a deployment
 * protection token never reaches another host. Each request, body included,
 * fails after `timeout` milliseconds, and the whole check stops after
 * `deadline`. `onFailure` hears of each problem as it's found.
 */
export async function checkGuideAssets({
  origin,
  manifest,
  assets = picturesUrl,
  headers = new Headers(),
  fetcher = fetch,
  timeout = requestTimeout,
  deadline = checkDeadline,
  onFailure = () => {},
}: {
  origin: string;
  manifest: Manifest;
  assets?: string;
  headers?: Headers;
  fetcher?: Fetch;
  timeout?: number;
  deadline?: number;
  onFailure?: (failure: string) => void;
}) {
  const overall = AbortSignal.timeout(deadline);
  const signal = () => AbortSignal.any([AbortSignal.timeout(timeout), overall]);
  const failures: string[] = [];
  const report = (problems: string[]) => {
    for (const problem of problems) onFailure(problem);
    return problems;
  };
  let unchecked = 0;
  /** The problems with one served file, labelled `label`. */
  async function file(
    label: string,
    url: URL,
    path: string,
    hash: string,
    sent: Headers,
  ) {
    if (overall.aborted) {
      unchecked++;
      return [];
    }
    const result = await served(fetcher, url, sent, signal());
    if ("error" in result) return report([`${label}: ${result.error}`]);
    if (result.hash !== hash) return report([`${label}: different bytes`]);
    if (!hasSignature(path, result.bytes))
      return report([`${label}: isn't a ${contentType(path)} file`]);
    return report(headerProblems(label, path, result.headers));
  }
  /** The problems with a served manifest, labelled `label`. */
  async function manifestProblems(label: string, url: URL, sent: Headers) {
    const result = await manifestAt(fetcher, url, sent, signal());
    return report([
      ...manifestFailures(label, result, manifest),
      ...("headers" in result
        ? headerProblems(label, "manifest.json", result.headers)
        : []),
    ]);
  }

  const site = (path: string) => new URL(`/exercise-guides/${path}`, origin);
  failures.push(
    ...(await manifestProblems(
      "manifest.json",
      site("manifest.json"),
      headers,
    )),
  );
  const fromSite = await mapLimited(
    Object.entries(manifest.pictures),
    concurrency,
    ([path, hash]) => file(path, site(path), path, hash, headers),
  );
  failures.push(...fromSite.flat());
  const bucket = (path: string) => new URL(path, assets);
  const none = new Headers();
  const assetsManifest = bucket("manifest.json");
  if (overall.aborted) unchecked++;
  else
    failures.push(
      ...(await manifestProblems(assetsManifest.href, assetsManifest, none)),
    );
  const fromBucket = await mapLimited(
    Object.entries(allPictures(manifest)),
    concurrency,
    ([path, hash]) => file(bucket(path).href, bucket(path), path, hash, none),
  );
  failures.push(...fromBucket.flat());
  if (unchecked)
    failures.push(
      ...report([
        `${unchecked} files weren't checked within the ${deadline / 1000}-second limit`,
      ]),
    );
  return failures;
}
