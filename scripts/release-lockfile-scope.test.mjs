import assert from "node:assert/strict";
import test from "node:test";
import {
  keySegments,
  lockfileChangeAffects,
  parseBunLock,
  reachable,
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

test("rejects malformed lockfiles instead of repairing them", () => {
  const valid = bunLock(fixture());
  assert.doesNotThrow(() => parseBunLock(valid));
  const malformed = {
    "empty object with a comma": valid.replace('"sha512-ts"', "{,}"),
    "empty array with a comma": valid.replace('"sha512-ts"', "[,]"),
    "double trailing comma": valid.replace('"sha512-ts"', '"sha512-ts",,'),
    "comma after a key": valid.replace('"name": "repo"', '"name": ,'),
    "packages as an array": JSON.stringify({ workspaces: {}, packages: [] }),
    "package row without a spec": JSON.stringify({
      workspaces: {},
      packages: { a: [1] },
    }),
    "workspace that is not an object": JSON.stringify({
      workspaces: { "": [] },
      packages: {},
    }),
  };
  for (const [name, text] of Object.entries(malformed)) {
    assert.throws(() => parseBunLock(text), undefined, name);
    assert.throws(
      () => lockfileChangeAffects(valid, text, map),
      undefined,
      name,
    );
  }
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
  const reached = reachable(fixture(), map);
  assert.deepEqual([...reached.dirs].sort(), ["", "apps/map", "packages/ui"]);
  assert.deepEqual([...reached.keys].sort(), [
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

test("a sibling's package that competes for a root command releases every app", () => {
  // Bun links the first provider of a command name into the root .bin.
  const withAstroCommand = fixture();
  withAstroCommand.packages.astro[2].bin = { astro: "astro.js" };
  const competing = structuredClone(withAstroCommand);
  competing.packages["aa-astro-tools"] = [
    "aa-astro-tools@1.0.0",
    "",
    { bin: { astro: "cli.js" } },
    "sha512-tools",
  ];
  competing.workspaces["apps/blog"].dependencies["aa-astro-tools"] = "1.0.0";
  assert.equal(
    lockfileChangeAffects(bunLock(withAstroCommand), bunLock(competing), map),
    true,
  );

  // A command name only one provider links stays with the apps that reach it.
  const [plainBefore, plainAfter] = change((lock) => {
    lock.packages.extra = [
      "extra@1.0.0",
      "",
      { bin: { extra: "cli.js" } },
      "sha512-extra",
    ];
    lock.workspaces["apps/blog"].dependencies.extra = "1.0.0";
  });
  assert.equal(lockfileChangeAffects(plainBefore, plainAfter, map), false);
  assert.equal(lockfileChangeAffects(plainBefore, plainAfter, blog), true);

  // Moving a contested provider between workspaces changes link order.
  const contested = (lock) => {
    lock.packages.astro[2].bin = { astro: "astro.js" };
    lock.packages.rival = [
      "rival@1.0.0",
      "",
      { bin: { astro: "rival.js" } },
      "sha512-rival",
    ];
    lock.workspaces["apps/blog"].dependencies.rival = "1.0.0";
  };
  const base = fixture();
  contested(base);
  const moved = structuredClone(base);
  delete moved.workspaces["apps/blog"].dependencies.rival;
  moved.workspaces["packages/ui"].dependencies.rival = "1.0.0";
  // The root-only install reaches neither workspace nor the moved package.
  assert.equal(lockfileChangeAffects(bunLock(base), bunLock(moved), []), true);
  // A whole bin directory hides its command names, so every provider counts as
  // contested.
  const [dirBefore, dirAfter] = change((lock) => {
    lock.packages.rollup[2] = { binDir: "bin" };
    lock.packages.extra = [
      "extra@1.0.0",
      "",
      { bin: { extra: "cli.js" } },
      "sha512-extra",
    ];
  });
  assert.equal(lockfileChangeAffects(dirBefore, dirAfter, blog), true);
});

test("follows workspace links, including aliases and root dependencies", () => {
  const linked = (lock) => {
    lock.workspaces["packages/kit"] = {
      name: "@shared/kit",
      dependencies: { tiny: "2.0.0" },
    };
    lock.packages["kit-alias"] = ["@shared/kit@workspace:packages/kit"];
    lock.packages.tiny = ["tiny@2.0.0", "", {}, "sha512-tiny2"];
  };
  const viaApp = fixture();
  linked(viaApp);
  viaApp.workspaces["apps/map"].dependencies["kit-alias"] =
    "workspace:packages/kit";
  const viaRoot = fixture();
  linked(viaRoot);
  viaRoot.workspaces[""].dependencies = {
    "kit-alias": "workspace:packages/kit",
  };
  for (const [name, start] of Object.entries({ viaApp, viaRoot })) {
    const upgraded = structuredClone(start);
    upgraded.packages.tiny[0] = "tiny@2.0.1";
    assert.equal(
      lockfileChangeAffects(bunLock(start), bunLock(upgraded), map),
      true,
      `${name}: linked workspace dependency`,
    );
    const declared = structuredClone(start);
    declared.workspaces["packages/kit"].dependencies.tiny = "2.0.1";
    assert.equal(
      lockfileChangeAffects(bunLock(start), bunLock(declared), map),
      true,
      `${name}: linked workspace entry`,
    );
  }
  assert.deepEqual([...reachable(viaApp, map).dirs].sort(), [
    "",
    "apps/map",
    "packages/kit",
    "packages/ui",
  ]);
});

test("peers reach every copy of the package", () => {
  const withPeer = (lock) => {
    lock.packages.vite[2].peerDependencies = { astro: "*" };
  };
  const [before, after] = change((lock) => {
    withPeer(lock);
    lock.packages["blog/astro"][0] = "astro@5.2.0";
  });
  const start = fixture();
  withPeer(start);
  assert.equal(lockfileChangeAffects(bunLock(start), after, map), true);
  assert.equal(lockfileChangeAffects(before, after, map), true);
});

test("unlinked workspace keys release every app", () => {
  const [before, after] = change((lock) => {
    lock.packages["./blog/astro"] = ["astro@5.3.0", "", {}, "sha512-astro53"];
  });
  assert.equal(lockfileChangeAffects(before, after, map), true);
});

test("an alias's string bin competes under the alias name", () => {
  const start = fixture();
  start.packages["probe-tool"] = [
    "probe-tool@1.0.0",
    "",
    { bin: { "release-probe": "cli.js" } },
    "sha512-probe",
  ];
  start.workspaces["apps/map"].dependencies["probe-tool"] = "1.0.0";
  start.packages["release-probe"] = [
    "@babel/parser@7.28.4",
    "",
    { bin: "./bin/parser.js" },
    "sha512-parser4",
  ];
  start.workspaces["apps/blog"].dependencies["release-probe"] =
    "npm:@babel/parser@7.28.4";
  const upgraded = structuredClone(start);
  upgraded.packages["release-probe"][0] = "@babel/parser@7.28.5";
  upgraded.workspaces["apps/blog"].dependencies["release-probe"] =
    "npm:@babel/parser@7.28.5";
  assert.equal(
    lockfileChangeAffects(bunLock(start), bunLock(upgraded), map),
    true,
  );
});

test("a peer declared as an npm alias reaches the target package", () => {
  const start = fixture();
  start.packages.vite[2].peerDependencies = {
    "peer-alt": "npm:is-number@>=6 <8",
  };
  start.packages["is-number"] = ["is-number@7.0.0", "", {}, "sha512-n7"];
  const downgraded = structuredClone(start);
  downgraded.packages["is-number"] = ["is-number@6.0.0", "", {}, "sha512-n6"];
  assert.equal(
    lockfileChangeAffects(bunLock(start), bunLock(downgraded), map),
    true,
  );
});

test("root dependencies resolve from the top level whatever the root is named", () => {
  const start = fixture();
  start.workspaces[""].dependencies = { "is-number": "7.0.0" };
  start.packages["is-number"] = ["is-number@7.0.0", "", {}, "sha512-n7"];
  start.packages["repo-tools"] = [
    "repo-tools@1.0.0",
    "",
    { dependencies: { "is-number": "6.0.0" } },
    "sha512-tools",
  ];
  start.packages["repo-tools/is-number"] = ["is-number@6.0.0", "", {}, "sha"];
  start.workspaces[""].name = "repo-tools";
  // The root is named like a package row, so the layout is unattributable.
  const changed = structuredClone(start);
  changed.packages["is-number"] = ["is-number@7.0.1", "", {}, "sha512-n71"];
  assert.equal(
    lockfileChangeAffects(bunLock(start), bunLock(changed), blog),
    true,
  );
  // The root's own declaration resolves to the bare row, not the copy nested
  // under the package that shares the root's name.
  const { keys } = reachable(start, []);
  assert.equal(keys.has("is-number"), true);
  assert.equal(keys.has("repo-tools/is-number"), false);
});

test("unsupported layouts release every app", () => {
  const layouts = {
    "tarball that looks like a workspace link": (lock) => {
      lock.packages["external-pkg"] = [
        "external-pkg@../../artifact@workspace:stage.tgz",
        "",
        {},
        "sha",
      ];
    },
    "registry row named like a workspace": (lock) => {
      lock.packages.blog = ["blog@1.0.0", "", {}, "sha512-blog"];
    },
    "spec without a version": (lock) => {
      lock.packages.astro[0] = "missing-version-delimiter";
    },
    "git source": (lock) => {
      lock.packages.astro[0] = "astro@github:withastro/astro#main";
    },
    "file dependency": (lock) => {
      lock.workspaces["apps/blog"].dependencies.local = "file:../local";
    },
    "short registry row": (lock) => {
      lock.packages.astro = ["astro@5.0.0", ""];
    },
  };
  for (const [name, edit] of Object.entries(layouts)) {
    const [before, after] = change(edit);
    assert.equal(lockfileChangeAffects(before, after, map), true, name);
  }
});
