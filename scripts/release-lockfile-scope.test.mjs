import assert from "node:assert/strict";
import test from "node:test";
import {
  keySegments,
  lockfileChangeAffects,
  parseBunLock,
  reachablePackages,
  resolveKey,
} from "./release-lockfile-scope.mjs";

// Serialises like bun.lock: two-space JSON with trailing commas.
function bunLock(lock) {
  return JSON.stringify(lock, null, 2).replace(/\n(\s*)([}\]])/g, ",\n$1$2");
}

function fixture() {
  return {
    lockfileVersion: 1,
    workspaces: {
      "": { name: "repo", devDependencies: { typescript: "5.0.0" } },
      "apps/map": {
        name: "map",
        dependencies: { "@shared/ui": "workspace:*", vite: "7.0.0" },
      },
      "apps/blog": {
        name: "blog",
        dependencies: { astro: "5.0.0", "@scope/kit": "1.0.0" },
      },
      "packages/ui": { name: "@shared/ui", dependencies: { clsx: "2.0.0" } },
    },
    overrides: { postcss: "8.0.0" },
    packages: {
      typescript: ["typescript@5.0.0", "", {}, "sha512-ts"],
      "@shared/ui": ["@shared/ui@workspace:packages/ui"],
      clsx: ["clsx@2.0.0", "", {}, "sha512-clsx"],
      vite: ["vite@7.0.0", "", { dependencies: { rollup: "4.0.0" } }, "sha"],
      rollup: ["rollup@4.0.0", "", {}, "sha512-rollup"],
      astro: ["astro@5.0.0", "", { dependencies: { rollup: "3.0.0" } }, "sha"],
      "blog/astro": ["astro@5.1.0", "", {}, "sha512-astro51"],
      "astro/rollup": ["rollup@3.0.0", "", {}, "sha512-rollup3"],
      "@scope/kit": [
        "@scope/kit@1.0.0",
        "",
        { dependencies: { tiny: "1.0.0" } },
        "sha",
      ],
      "@scope/kit/tiny": ["tiny@1.0.0", "", {}, "sha512-tiny"],
    },
  };
}

const map = ["apps/map", "packages/ui"];
const blog = ["apps/blog"];

function change(edit) {
  const before = fixture();
  const after = structuredClone(before);
  edit(after);
  return [bunLock(before), bunLock(after)];
}

test("parses trailing commas without touching string contents", () => {
  const lock = parseBunLock(
    '{ "workspaces": { "": { "name": "a,}" }, }, "packages": { "x": ["x@1", ",]"], }, }',
  );
  assert.equal(lock.workspaces[""].name, "a,}");
  assert.deepEqual(lock.packages.x, ["x@1", ",]"]);
  assert.throws(() => parseBunLock('{ "packages": {} }'));
  assert.throws(() => parseBunLock("{"));
});

test("resolves nested keys from the nearest dependent outward", () => {
  const { packages } = fixture();
  assert.deepEqual(keySegments("blog/@scope/kit/tiny"), [
    "blog",
    "@scope/kit",
    "tiny",
  ]);
  assert.equal(resolveKey(packages, "blog", "astro"), "blog/astro");
  assert.equal(resolveKey(packages, "map", "astro"), "astro");
  assert.equal(resolveKey(packages, "astro", "rollup"), "astro/rollup");
  assert.equal(resolveKey(packages, "vite", "rollup"), "rollup");
  assert.equal(resolveKey(packages, "@scope/kit", "tiny"), "@scope/kit/tiny");
  assert.equal(resolveKey(packages, "map", "missing"), null);
});

test("reaches the root workspace, the app and its workspace packages", () => {
  const reached = reachablePackages(fixture(), map);
  assert.deepEqual([...reached].sort(), [
    "@shared/ui",
    "clsx",
    "rollup",
    "typescript",
    "vite",
  ]);
});

test("ignores package changes that only another application installs", () => {
  const [before, after] = change((lock) => {
    lock.packages["blog/astro"][0] = "astro@5.2.0";
    lock.packages["astro/rollup"][3] = "sha512-other";
    lock.packages["@scope/kit/tiny"][0] = "tiny@1.0.1";
    lock.packages.extra = ["extra@1.0.0", "", {}, "sha512-extra"];
    lock.workspaces["apps/blog"].dependencies.extra = "1.0.0";
  });
  assert.equal(lockfileChangeAffects(before, after, map), false);
  assert.equal(lockfileChangeAffects(before, after, blog), true);
});

test("releases when the change reaches the application's packages", () => {
  const cases = {
    "direct dependency": (lock) => (lock.packages.vite[0] = "vite@7.0.1"),
    "transitive dependency": (lock) => (lock.packages.rollup[3] = "sha512-x"),
    "workspace package dependency": (lock) =>
      (lock.packages.clsx[0] = "clsx@2.0.1"),
    "root workspace": (lock) =>
      (lock.workspaces[""].devDependencies.prettier = "3.0.0"),
    "application workspace": (lock) =>
      (lock.workspaces["apps/map"].dependencies.zod = "4.0.0"),
    "removed dependency": (lock) => delete lock.packages.rollup,
    overrides: (lock) => (lock.overrides.postcss = "8.0.1"),
    "lockfile format": (lock) => (lock.lockfileVersion = 2),
  };
  for (const [name, edit] of Object.entries(cases)) {
    const [before, after] = change(edit);
    assert.equal(lockfileChangeAffects(before, after, map), true, name);
  }
});

test("a dependency added to the application is reached through the new lockfile", () => {
  const [before, after] = change((lock) => {
    lock.packages.zod = ["zod@4.0.0", "", {}, "sha512-zod"];
    lock.workspaces["packages/ui"].dependencies.zod = "4.0.0";
  });
  assert.equal(lockfileChangeAffects(before, after, map), true);
  assert.equal(lockfileChangeAffects(before, after, blog), false);
});

test("an unchanged lockfile affects nothing", () => {
  const [before, after] = change(() => {});
  assert.equal(lockfileChangeAffects(before, after, map), false);
});
