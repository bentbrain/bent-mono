import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { checkGuideAssets } from "../scripts/guide-assets";

const hash = (text: string) =>
  createHash("sha256").update(new TextEncoder().encode(text)).digest("hex");
/** A site serving `files` (path under /exercise-guides/ → bytes) and an optional manifest. */
function site(files: Record<string, string>, manifest = true) {
  return (path: string) => {
    if (path === "manifest.json")
      return manifest
        ? Response.json({
            pictures: Object.fromEntries(
              Object.entries(files).map(([name, bytes]) => [name, hash(bytes)]),
            ),
          })
        : new Response("missing", { status: 404 });
    const bytes = files[path];
    return bytes === undefined
      ? new Response("missing", { status: 404 })
      : new Response(bytes);
  };
}
function fetcherFor(sites: Record<string, (path: string) => Response>) {
  return async (url: URL) => {
    const serve = sites[url.origin];
    if (!serve) throw new Error(`No site at ${url.origin}`);
    return serve(url.pathname.replace("/exercise-guides/", ""));
  };
}
const production = "https://fitness.bent.build";
const candidate = "https://candidate.example.com";
const released = {
  "row.png": "legacy row",
  "row-aaaa.png": "row first revision",
  "thumbs/row-aaaa.jpg": "row first thumb",
};

test("a deployment that serves every picture in the checkout passes", async () => {
  const checkout = Object.fromEntries(
    Object.entries(released).map(([name, bytes]) => [name, hash(bytes)]),
  );
  const failures = await checkGuideAssets({
    origin: production,
    checkout,
    fetcher: fetcherFor({ [production]: site(released) }),
  });
  expect(failures).toEqual([]);
});

test("changed bytes and missing pictures are reported", async () => {
  const checkout = Object.fromEntries(
    Object.entries(released).map(([name, bytes]) => [name, hash(bytes)]),
  );
  const failures = await checkGuideAssets({
    origin: candidate,
    checkout,
    fetcher: fetcherFor({
      [candidate]: site({
        "row.png": "edited",
        "row-aaaa.png": released["row-aaaa.png"],
      }),
    }),
  });
  expect(failures).toContain("row.png: different bytes");
  expect(failures).toContain("thumbs/row-aaaa.jpg: HTTP 404");
  expect(failures).toContain(
    "manifest.json: row.png isn't listed as it is here",
  );
});

test("a deployment without a valid manifest is refused", async () => {
  const checkout = { "row.png": hash("legacy row") };
  const missing = await checkGuideAssets({
    origin: candidate,
    checkout,
    fetcher: fetcherFor({
      [candidate]: site({ "row.png": "legacy row" }, false),
    }),
  });
  expect(missing).toEqual(["manifest.json: HTTP 404"]);
  const empty = await checkGuideAssets({
    origin: candidate,
    checkout,
    fetcher: fetcherFor({
      [candidate]: (path) =>
        path === "manifest.json"
          ? Response.json({})
          : new Response("legacy row"),
    }),
  });
  expect(empty).toEqual([
    "manifest.json: invalid manifest: it has no pictures",
  ]);
});

test("redirects are refused", async () => {
  const redirects = new Set<RequestRedirect | undefined>();
  await checkGuideAssets({
    origin: candidate,
    checkout: { "row.png": hash("legacy row") },
    fetcher: async (_url, init) => {
      redirects.add(init.redirect);
      return new Response("legacy row");
    },
  });
  expect([...redirects]).toEqual(["error"]);
});
