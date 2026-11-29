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

test("a release that drops a picture production serves is refused", async () => {
  // The candidate's checkout deleted the superseded revision.
  const kept = { "row.png": released["row.png"], "row-bbbb.png": "row second" };
  const checkout = Object.fromEntries(
    Object.entries(kept).map(([name, bytes]) => [name, hash(bytes)]),
  );
  const failures = await checkGuideAssets({
    origin: candidate,
    checkout,
    baseline: production,
    fetcher: fetcherFor({
      [production]: site(released),
      [candidate]: site(kept),
    }),
  });
  expect(failures).toContain(
    `row-aaaa.png: served by ${production} but missing here`,
  );
  expect(failures).toContain(
    `thumbs/row-aaaa.jpg: served by ${production} but missing here`,
  );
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

test("before production has a manifest, the legacy pictures must stay as they were", async () => {
  const legacy = { "row.png": hash("legacy row") };
  const edited = { "row.png": "edited legacy row" };
  const changed = await checkGuideAssets({
    origin: candidate,
    checkout: { "row.png": hash(edited["row.png"]) },
    baseline: production,
    legacy,
    fetcher: fetcherFor({
      [production]: site({ "row.png": "legacy row" }, false),
      [candidate]: site(edited),
    }),
  });
  expect(changed).toContain(
    `row.png: different bytes here than on ${production}`,
  );
  const dropped = await checkGuideAssets({
    origin: candidate,
    checkout: { "row-bbbb.png": hash("row second") },
    baseline: production,
    legacy,
    fetcher: fetcherFor({
      [production]: site({ "row.png": "legacy row" }, false),
      [candidate]: site({ "row-bbbb.png": "row second" }),
    }),
  });
  expect(dropped).toContain(
    `row.png: served by ${production} but missing here`,
  );
});

test("an invalid baseline manifest or a candidate without one is refused", async () => {
  const checkout = { "row.png": hash("legacy row") };
  const failures = await checkGuideAssets({
    origin: candidate,
    checkout,
    baseline: production,
    fetcher: fetcherFor({
      [production]: (path) =>
        path === "manifest.json"
          ? Response.json({})
          : new Response("missing", { status: 404 }),
      [candidate]: site({ "row.png": "legacy row" }, false),
    }),
  });
  expect(failures).toContain(
    `${production}'s picture manifest: invalid manifest: it has no pictures`,
  );
  expect(failures).toContain("manifest.json: HTTP 404");
});

test("a promoted candidate's manifest lists exactly the checkout's pictures", async () => {
  const checkout = { "row.png": hash("legacy row") };
  const failures = await checkGuideAssets({
    origin: candidate,
    checkout,
    baseline: production,
    fetcher: fetcherFor({
      [production]: site({ "row.png": "legacy row" }),
      [candidate]: site({ "row.png": "legacy row", "extra.png": "extra" }),
    }),
  });
  expect(failures).toEqual(["manifest.json: lists pictures that aren't here"]);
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
