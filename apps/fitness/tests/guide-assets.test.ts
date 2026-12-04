import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  cacheControl,
  checkGuideAssets,
  contentType,
  hasSignature,
  parseManifest,
} from "../scripts/guide-assets";
import type { Manifest } from "../scripts/guide-assets";

const hash = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");
const hashes = (files: Record<string, Buffer>) =>
  Object.fromEntries(
    Object.entries(files).map(([name, bytes]) => [name, hash(bytes)]),
  );
/** Synthetic file contents that start as a file of `path`'s type does. */
function file(path: string, text: string) {
  const start = path.endsWith(".png")
    ? [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    : path.endsWith(".jpg")
      ? [0xff, 0xd8]
      : [0, 0, 0, 0x1c, ...Buffer.from("ftypavif")];
  return Buffer.concat([Buffer.from(start), Buffer.from(text)]);
}
const files = (texts: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(texts).map(([path, text]) => [path, file(path, text)]),
  );

const production = "https://fitness.bent.build";
const assets = "https://assets.example.com/fitness/exercise-guides/";
const pictures = files({
  "row.png": "legacy row",
  "row-aaaaaaaaaa.png": "row first revision",
  "thumbs/row-aaaaaaaaaa.jpg": "row first thumb",
});
const encoded = files({
  "row-aaaaaaaaaa.avif": "row first revision, smaller",
  "thumbs/row-aaaaaaaaaa.avif": "row first thumb, smaller",
});
const manifest: Manifest = {
  pictures: hashes(pictures),
  encoded: hashes(encoded),
};

type Serve = (path: string) => Response;
/** Serves `files` with the bucket's headers, and `listed` as the manifest. */
function folder(
  served: Record<string, Buffer>,
  listed: Manifest | null = manifest,
): Serve {
  return (path) => {
    if (path === "manifest.json")
      return listed
        ? new Response(JSON.stringify(listed), {
            headers: {
              "content-type": contentType("manifest.json"),
              "cache-control": cacheControl("manifest.json"),
            },
          })
        : new Response("missing", { status: 404 });
    const bytes = served[path];
    return bytes === undefined
      ? new Response("missing", { status: 404 })
      : new Response(new Uint8Array(bytes), {
          headers: {
            "content-type": contentType(path),
            "cache-control": cacheControl(path),
          },
        });
  };
}
function fetcher(site: Serve, bucket: Serve) {
  return async (url: URL) => {
    if (
      url.origin === production &&
      url.pathname.startsWith("/exercise-guides/")
    )
      return site(url.pathname.slice("/exercise-guides/".length));
    if (url.href.startsWith(assets))
      return bucket(url.href.slice(assets.length));
    throw new Error(`Nothing at ${url.href}`);
  };
}
const check = (site: Serve, bucket: Serve) =>
  checkGuideAssets({
    origin: production,
    assets,
    manifest,
    fetcher: fetcher(site, bucket),
  });

test("Fitness and the bucket serving every listed picture pass", async () => {
  expect(
    await check(folder(pictures), folder({ ...pictures, ...encoded })),
  ).toEqual([]);
});

test("changed bytes and missing pictures are reported on either host", async () => {
  const failures = await check(
    folder({
      "row.png": file("row.png", "edited"),
      "row-aaaaaaaaaa.png": file("row-aaaaaaaaaa.png", "row first revision"),
    }),
    folder({
      ...pictures,
      "row-aaaaaaaaaa.avif": file("row-aaaaaaaaaa.avif", "edited"),
    }),
  );
  expect(failures).toEqual([
    "row.png: different bytes",
    "thumbs/row-aaaaaaaaaa.jpg: HTTP 404",
    `${assets}row-aaaaaaaaaa.avif: different bytes`,
    `${assets}thumbs/row-aaaaaaaaaa.avif: HTTP 404`,
  ]);
});

test("a manifest that misses a picture or is absent is refused", async () => {
  const older: Manifest = { pictures: manifest.pictures, encoded: {} };
  const failures = await check(
    folder(pictures, older),
    folder({ ...pictures, ...encoded }, null),
  );
  expect(failures).toEqual([
    "manifest.json: row-aaaaaaaaaa.avif isn't listed as it is here",
    "manifest.json: thumbs/row-aaaaaaaaaa.avif isn't listed as it is here",
    `${assets}manifest.json: HTTP 404`,
  ]);
});

test("the bucket must serve each file's media type and cache lifetime", async () => {
  const bucket = folder({ ...pictures, ...encoded });
  const failures = await check(folder(pictures), (path) => {
    const response = bucket(path);
    if (path !== "row-aaaaaaaaaa.avif") return response;
    return new Response(response.body, {
      headers: { "content-type": "application/octet-stream" },
    });
  });
  expect(failures).toEqual([
    `${assets}row-aaaaaaaaaa.avif: served as application/octet-stream`,
    `${assets}row-aaaaaaaaaa.avif: cached as none`,
  ]);
});

test("pictures are cached for a year and the manifest briefly", () => {
  expect(cacheControl("row-aaaaaaaaaa.avif")).toBe(
    "public, max-age=31536000, immutable",
  );
  expect(cacheControl("row.png")).toBe("public, max-age=31536000, immutable");
  expect(cacheControl("manifest.json")).toBe("public, max-age=300");
  expect(contentType("thumbs/row.jpg")).toBe("image/jpeg");
  expect(contentType("row-aaaaaaaaaa.avif")).toBe("image/avif");
});

test("manifests are validated", () => {
  expect(parseManifest({})).toBe("it has no pictures");
  expect(parseManifest({ pictures: {} })).toBe("it lists no pictures");
  expect(parseManifest({ pictures: manifest.pictures })).toEqual({
    pictures: manifest.pictures,
    encoded: {},
  });
  expect(
    parseManifest({
      pictures: manifest.pictures,
      encoded: { "row.avif": hash("x") },
    }),
  ).toBe("row.avif isn't a valid entry");
});

test("only Fitness gets the request headers, and redirects are refused", async () => {
  const seen: { host: string; token: string | null; redirect?: string }[] = [];
  const bucket = folder({ ...pictures, ...encoded });
  const site = folder(pictures);
  await checkGuideAssets({
    origin: production,
    assets,
    manifest,
    headers: new Headers({ "x-vercel-protection-bypass": "secret" }),
    fetcher: async (url, init) => {
      seen.push({
        host: url.host,
        token: new Headers(init.headers).get("x-vercel-protection-bypass"),
        redirect: init.redirect,
      });
      return fetcher(site, bucket)(url);
    },
  });
  expect(new Set(seen.map((item) => item.redirect))).toEqual(
    new Set(["error"]),
  );
  for (const item of seen)
    expect(item.token).toBe(
      item.host === "fitness.bent.build" ? "secret" : null,
    );
});

test("a picture that isn't the type its name says is refused", async () => {
  const text = Buffer.from("not a picture");
  const wrong: Manifest = {
    pictures: manifest.pictures,
    encoded: { ...manifest.encoded, "row-aaaaaaaaaa.avif": hash(text) },
  };
  const failures = await checkGuideAssets({
    origin: production,
    assets,
    manifest: wrong,
    fetcher: fetcher(
      folder(pictures, wrong),
      folder({ ...pictures, ...encoded, "row-aaaaaaaaaa.avif": text }, wrong),
    ),
  });
  expect(failures).toEqual([
    `${assets}row-aaaaaaaaaa.avif: isn't a image/avif file`,
  ]);
  expect(hasSignature("row.png", file("row.png", "x"))).toBe(true);
  expect(hasSignature("row.avif", file("row.png", "x"))).toBe(false);
});

test("the bucket's manifest must be JSON with a short cache lifetime", async () => {
  const bucket = folder({ ...pictures, ...encoded });
  const failures = await check(folder(pictures), (path) => {
    const response = bucket(path);
    if (path !== "manifest.json") return response;
    return new Response(response.body, {
      headers: {
        "content-type": "text/html",
        "cache-control": cacheControl("row.png"),
      },
    });
  });
  expect(failures).toEqual([
    `${assets}manifest.json: served as text/html`,
    `${assets}manifest.json: cached as public, max-age=31536000, immutable`,
  ]);
});

test("served manifests may list more files than the checkout", async () => {
  const later = files({ "thumbs/row.jpg": "legacy row thumb" });
  const larger: Manifest = {
    pictures: { ...manifest.pictures, ...hashes(later) },
    encoded: manifest.encoded,
  };
  expect(
    await check(
      folder(pictures, larger),
      folder({ ...pictures, ...encoded }, larger),
    ),
  ).toEqual([]);
});

test("a response that stalls fails with its URL after the deadline", async () => {
  const bucket = folder({ ...pictures, ...encoded });
  const site = folder(pictures);
  const stalled = `${assets}thumbs/row-aaaaaaaaaa.avif`;
  const failures = await checkGuideAssets({
    origin: production,
    assets,
    manifest,
    timeout: 50,
    fetcher: async (url, init) => {
      if (url.href !== stalled) return fetcher(site, bucket)(url);
      // Headers arrive, then the body never finishes.
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([0]));
          init.signal?.addEventListener("abort", () =>
            controller.error(init.signal?.reason),
          );
        },
      });
      return new Response(body);
    },
  });
  expect(failures).toHaveLength(1);
  expect(failures[0]).toStartWith(`${stalled}: TimeoutError`);
});

test("Fitness must serve each picture's media type and cache lifetime", async () => {
  const site = folder(pictures);
  const failures = await check(
    (path) => {
      const response = site(path);
      if (path === "row.png")
        return new Response(response.body, {
          headers: {
            "content-type": "text/html",
            "cache-control": cacheControl("row.png"),
          },
        });
      if (path === "row-aaaaaaaaaa.png" || path === "manifest.json")
        return new Response(response.body, {
          headers: {
            "content-type": contentType(path),
            "cache-control": "private, no-store",
          },
        });
      return response;
    },
    folder({ ...pictures, ...encoded }),
  );
  expect(failures).toEqual([
    "manifest.json: cached as private, no-store",
    "row.png: served as text/html",
    "row-aaaaaaaaaa.png: cached as private, no-store",
  ]);
});

test("each failure is reported while later requests are still open", async () => {
  const site = folder(pictures);
  const bucket = folder({ ...pictures, ...encoded });
  const heard: string[] = [];
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let bucketAsked = false;
  const running = checkGuideAssets({
    origin: production,
    assets,
    manifest,
    onFailure: (failure) => heard.push(failure),
    fetcher: async (url) => {
      if (url.origin === production) {
        const response = site(url.pathname.slice("/exercise-guides/".length));
        if (url.pathname.endsWith("/row.png"))
          return new Response(response.body, {
            headers: {
              "content-type": "text/html",
              "cache-control": cacheControl("row.png"),
            },
          });
        return response;
      }
      // The bucket answers only once the test lets it.
      bucketAsked = true;
      await held;
      return bucket(url.href.slice(assets.length));
    },
  });
  const until = Date.now() + 2_000;
  while (!bucketAsked && Date.now() < until) await Bun.sleep(5);
  expect(bucketAsked).toBeTrue();
  expect(heard).toEqual(["row.png: served as text/html"]);
  release();
  expect(await running).toEqual(["row.png: served as text/html"]);
});

test("a stalled bucket ends the check at its deadline, reporting as it goes", async () => {
  const site = folder(pictures);
  const heard: string[] = [];
  const started = Date.now();
  const failures = await checkGuideAssets({
    origin: production,
    assets,
    manifest,
    timeout: 60_000,
    deadline: 200,
    onFailure: (failure) => heard.push(failure),
    fetcher: async (url, init) => {
      if (url.origin === production) return fetcher(site, site)(url);
      // The bucket never answers.
      return new Promise((_, reject) =>
        init.signal?.addEventListener("abort", () =>
          reject(init.signal?.reason),
        ),
      );
    },
  });
  expect(Date.now() - started).toBeLessThan(2_000);
  expect(failures[0]).toStartWith(`${assets}manifest.json: TimeoutError`);
  expect(failures.at(-1)).toBe(
    "5 files weren't checked within the 0.2-second limit",
  );
  expect(heard).toEqual(failures);
});
