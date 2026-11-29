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
  expect(failures).toEqual([
    "row.png: different bytes",
    "thumbs/row-aaaa.jpg: HTTP 404",
  ]);
});

test("before production has a manifest, its served pictures must keep their bytes", async () => {
  const checkout = { "row.png": hash("edited legacy row") };
  const failures = await checkGuideAssets({
    origin: candidate,
    checkout,
    baseline: production,
    fetcher: fetcherFor({
      [production]: site({ "row.png": "legacy row" }, false),
      [candidate]: site({ "row.png": "edited legacy row" }),
    }),
  });
  expect(failures).toEqual([
    `row.png: different bytes here than on ${production}`,
  ]);
});

test("redirects are refused", async () => {
  let redirect: RequestRedirect | undefined;
  await checkGuideAssets({
    origin: candidate,
    checkout: { "row.png": hash("legacy row") },
    fetcher: async (_url, init) => {
      redirect = init.redirect;
      return new Response("legacy row");
    },
  });
  expect(redirect).toBe("error");
});
