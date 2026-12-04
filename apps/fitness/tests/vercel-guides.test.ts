import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToRegexp } from "path-to-regexp";
import type { Key } from "path-to-regexp";
import {
  cacheControl,
  picturesUrl,
  readManifest,
} from "../scripts/guide-assets";

type Rule = { source: string };
const config = JSON.parse(
  readFileSync(new URL("../vercel.json", import.meta.url), "utf8"),
) as {
  rewrites: (Rule & { destination: string })[];
  headers: (Rule & { headers: { key: string; value: string }[] })[];
};
// Vercel compiles `source` with path-to-regexp 6 and these options.
const matches = (source: string, path: string) =>
  pathToRegexp(source, [], {
    strict: true,
    sensitive: true,
    delimiter: "/",
  }).test(path);
/** Every value `vercel.json` sets for header `key` on `path`. */
const headerValues = (path: string, key: string) =>
  config.headers
    .filter((rule) => matches(rule.source, path))
    .flatMap((rule) => rule.headers)
    .filter((header) => header.key.toLowerCase() === key.toLowerCase())
    .map((header) => header.value);
/** Where `path` is rewritten to, if anywhere. */
function rewrite(path: string) {
  for (const rule of config.rewrites) {
    const keys: Key[] = [];
    const found = pathToRegexp(rule.source, keys, {
      strict: true,
      sensitive: true,
      delimiter: "/",
    }).exec(path);
    if (found)
      return keys.reduce(
        (url, key, index) =>
          url.replace(`:${key.name}`, found[index + 1] ?? ""),
        rule.destination,
      );
  }
  return undefined;
}

const pictures = Object.keys(readManifest().pictures);

test("released picture paths come from the bucket with the bucket's headers", () => {
  for (const path of pictures) {
    expect(rewrite(`/exercise-guides/${path}`)).toBe(`${picturesUrl}${path}`);
    // The bucket's immutable Cache-Control and media type pass through.
    expect(headerValues(`/exercise-guides/${path}`, "cache-control")).toEqual(
      [],
    );
    expect(headerValues(`/exercise-guides/${path}`, "x-frame-options")).toEqual(
      ["DENY"],
    );
  }
});

test("the manifest is cached briefly and other paths not at all", () => {
  expect(
    headerValues("/exercise-guides/manifest.json", "cache-control"),
  ).toEqual([cacheControl("manifest.json")]);
  expect(rewrite("/exercise-guides/manifest.json")).toBeUndefined();
  for (const path of [
    "/",
    "/privacy",
    "/api/contract",
    "/exercise-guides/",
    "/exercise-guides/manifest.json.bak",
    "/exercise-guides/row.webp",
    "/exercise-guides/thumbs/row.png",
    "/exercise-guides/row.png/extra",
    "/exercise-guidesrow.png",
  ]) {
    expect(headerValues(path, "cache-control")).toEqual(["private, no-store"]);
    expect(headerValues(path, "x-content-type-options")).toEqual(["nosniff"]);
  }
});
