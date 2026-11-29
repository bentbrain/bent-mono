/**
 * Guide pictures as a list of paths and hashes, and the check that a
 * deployment serves them. `public/exercise-guides/manifest.json` lists every
 * picture the site serves: each revision's sheet and thumbnail, earlier
 * revisions that released builds still use, and the plain `<id>.png` files
 * that the earliest builds load. Pictures are only ever added.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

/** Picture path under /exercise-guides/ → sha256 of its bytes. */
export type Pictures = Record<string, string>;

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** The pictures in a checkout's public/exercise-guides folder. */
export function picturesIn(directory: URL): Pictures {
  const names = [
    ...readdirSync(directory).filter((name) => name.endsWith(".png")),
    ...readdirSync(new URL("thumbs/", directory))
      .filter((name) => name.endsWith(".jpg"))
      .map((name) => `thumbs/${name}`),
  ].sort();
  return Object.fromEntries(
    names.map((name) => [name, sha256(readFileSync(new URL(name, directory)))]),
  );
}

type Fetch = (url: URL, init: RequestInit) => Promise<Response>;

async function served(
  fetcher: Fetch,
  origin: string,
  path: string,
  headers: Headers,
) {
  try {
    const response = await fetcher(
      new URL(`/exercise-guides/${path}`, origin),
      {
        headers,
        redirect: "error",
      },
    );
    const bytes = new Uint8Array(await response.arrayBuffer());
    return response.ok
      ? { hash: sha256(bytes) }
      : { error: `HTTP ${response.status}` };
  } catch (error) {
    return { error: String(error) };
  }
}

/**
 * The pictures Fitness served before the manifest existed: the plain sheets
 * and thumbnails that the earliest iPhone builds load. A site without a
 * manifest is checked against these.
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
/** A manifest's pictures, or an error when it isn't a valid manifest. */
export function parseManifest(value: unknown): Pictures | string {
  const pictures =
    value && typeof value === "object" && "pictures" in value
      ? (value as { pictures: unknown }).pictures
      : undefined;
  if (!pictures || typeof pictures !== "object" || Array.isArray(pictures))
    return "it has no pictures";
  const entries = Object.entries(pictures);
  if (entries.length === 0) return "it lists no pictures";
  for (const [path, hash] of entries)
    if (
      !picturePath.test(path) ||
      typeof hash !== "string" ||
      !/^[0-9a-f]{64}$/.test(hash)
    )
      return `${path} isn't a valid entry`;
  return pictures as Pictures;
}

type Manifest =
  | { kind: "pictures"; pictures: Pictures }
  | { kind: "missing" }
  | { kind: "error"; error: string };

async function manifestOf(
  fetcher: Fetch,
  origin: string,
  headers: Headers,
): Promise<Manifest> {
  try {
    const response = await fetcher(
      new URL("/exercise-guides/manifest.json", origin),
      { headers, redirect: "error" },
    );
    if (response.status === 404) return { kind: "missing" };
    if (!response.ok)
      return { kind: "error", error: `HTTP ${response.status}` };
    const parsed = parseManifest(await response.json());
    return typeof parsed === "string"
      ? { kind: "error", error: `invalid manifest: ${parsed}` }
      : { kind: "pictures", pictures: parsed };
  } catch (error) {
    return { kind: "error", error: String(error) };
  }
}

/**
 * The problems with a deployment's guide pictures. The deployment must
 * serve a valid manifest and every picture in `checkout` byte for byte.
 * Without a baseline (checking production for an iPhone build), its
 * manifest must include the checkout's pictures. With a `baseline` (the
 * current production site, before promoting a website deployment), its
 * manifest must equal the checkout's, and every picture the baseline lists
 * (or, before the baseline has a manifest, every legacy picture) must be in
 * the checkout with the same bytes, so no release drops or changes a
 * picture an installed app uses.
 */
export async function checkGuideAssets({
  origin,
  checkout,
  baseline,
  headers = new Headers(),
  fetcher = fetch,
  legacy = legacyPictures,
}: {
  origin: string;
  checkout: Pictures;
  baseline?: string;
  headers?: Headers;
  fetcher?: Fetch;
  legacy?: Pictures;
}) {
  const failures: string[] = [];
  if (baseline) {
    const before = await manifestOf(fetcher, baseline, new Headers());
    if (before.kind === "error")
      failures.push(`${baseline}'s picture manifest: ${before.error}`);
    const listed =
      before.kind === "pictures"
        ? before.pictures
        : before.kind === "missing"
          ? legacy
          : {};
    for (const [path, hash] of Object.entries(listed)) {
      const ours = checkout[path];
      if (ours === undefined)
        failures.push(`${path}: served by ${baseline} but missing here`);
      else if (ours !== hash)
        failures.push(`${path}: different bytes here than on ${baseline}`);
    }
  }
  const manifest = await manifestOf(fetcher, origin, headers);
  if (manifest.kind !== "pictures")
    failures.push(
      `manifest.json: ${manifest.kind === "error" ? manifest.error : "HTTP 404"}`,
    );
  else {
    for (const [path, hash] of Object.entries(checkout))
      if (manifest.pictures[path] !== hash)
        failures.push(`manifest.json: ${path} isn't listed as it is here`);
    if (
      baseline &&
      Object.keys(manifest.pictures).length !== Object.keys(checkout).length
    )
      failures.push("manifest.json: lists pictures that aren't here");
  }
  for (const [path, hash] of Object.entries(checkout)) {
    const result = await served(fetcher, origin, path, headers);
    if ("error" in result) failures.push(`${path}: ${result.error}`);
    else if (result.hash !== hash) failures.push(`${path}: different bytes`);
  }
  return failures;
}
