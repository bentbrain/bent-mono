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
 * The problems with a deployment's guide pictures: every picture in
 * `checkout` must be served byte for byte, and with a `baseline` (the
 * current production site), every picture the baseline lists in its
 * manifest must still be served with the same bytes, so no release drops a
 * picture an installed app uses.
 */
export async function checkGuideAssets({
  origin,
  checkout,
  baseline,
  headers = new Headers(),
  fetcher = fetch,
}: {
  origin: string;
  checkout: Pictures;
  baseline?: string;
  headers?: Headers;
  fetcher?: Fetch;
}) {
  const failures: string[] = [];
  const expected = new Map(Object.entries(checkout));
  if (baseline) {
    const response = await fetcher(
      new URL("/exercise-guides/manifest.json", baseline),
      { redirect: "error" },
    );
    if (response.status === 404)
      // Before the first manifest, the baseline's served pictures are the
      // list: each one it serves must keep its bytes here.
      for (const [path, hash] of expected) {
        const before = await served(fetcher, baseline, path, new Headers());
        if ("hash" in before && before.hash !== hash)
          failures.push(`${path}: different bytes here than on ${baseline}`);
      }
    else if (!response.ok)
      failures.push(`${baseline}'s picture manifest: HTTP ${response.status}`);
    else {
      const listed = (await response.json()) as { pictures?: Pictures };
      for (const [path, hash] of Object.entries(listed.pictures ?? {})) {
        const ours = expected.get(path);
        if (ours === undefined)
          failures.push(`${path}: served by ${baseline} but missing here`);
        else if (ours !== hash)
          failures.push(`${path}: different bytes here than on ${baseline}`);
      }
    }
  }
  for (const [path, hash] of expected) {
    const result = await served(fetcher, origin, path, headers);
    if ("error" in result) failures.push(`${path}: ${result.error}`);
    else if (result.hash !== hash) failures.push(`${path}: different bytes`);
  }
  return failures;
}
