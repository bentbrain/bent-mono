import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  balancedSuiteDirectory,
  browserMatrix,
  includesPath,
  shardFiles,
  specFiles,
  workspaceScope,
} from "./ci-scope.mjs";

const [task, app, part, total] = process.argv.slice(2);
const allowed = [
  "lint",
  "typecheck",
  "test",
  "knip",
  "build",
  "test:integration",
  "browser",
];
if (!allowed.includes(task)) throw new Error("Select a known workspace check.");

const selectedBrowser = task === "browser" && app ? `apps/${app}` : null;
if (
  selectedBrowser &&
  !browserMatrix({ packages: [{ path: selectedBrowser }] }).some(
    (entry) => String(entry.part) === part && String(entry.total) === total,
  )
) {
  throw new Error("Select a planned browser suite and shard.");
}
const scope = selectedBrowser
  ? null
  : workspaceScope(process.env, undefined, { browser: task === "browser" });
const affected = (directory) =>
  scope ? includesPath(scope, directory) : directory === selectedBrowser;
console.log(
  scope
    ? `CI: ${scope.reason}: ${scope.packages.map((item) => item.name).join(", ") || "no affected workspaces"}`
    : `CI: ${selectedBrowser} (${part}/${total})`,
);

// Disposable CI fixtures only. This runner never reads a production environment.
const env = {
  ...process.env,
  CI: "true",
  SKIP_ENV_VALIDATION: "1",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY:
    "pk_test_" + Buffer.from("example.invalid$").toString("base64"),
  CLERK_SECRET_KEY: "sk_test_" + "placeholder",
  NEXT_PUBLIC_CLERK_SIGN_IN_URL: "/sign-in",
  PAYLOAD_SECRET: "synthetic-build-fixture",
  DATABASE_URI: "postgresql://test:test@127.0.0.1:9/test",
  UPLOADTHING_TOKEN: Buffer.from(
    JSON.stringify({
      apiKey: "sk_" + "fixture",
      appId: "fixture",
      regions: ["sea1"],
    }),
  ).toString("base64"),
  PUBLIC_HOME_LATITUDE: "0",
  PUBLIC_HOME_LONGITUDE: "0",
  PUBLIC_HOME_BALCONY_BEARING: "90",
  PUBLIC_HOME_ALTITUDE_METRES: "1",
};

function run(command, args, cwd = process.cwd(), overrides = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env: { ...env, ...overrides },
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function application(directory, script, overrides, args = []) {
  if (affected(directory))
    run("bun", ["run", script, ...args], resolve(directory), overrides);
}

// A balanced suite runs its planned spec files; other suites use Playwright's
// own sharding.
function shardArguments() {
  if (!selectedBrowser || total === "1") return [];
  const directory = balancedSuiteDirectory(app);
  if (!directory) return [`--shard=${part}/${total}`];
  const weights =
    JSON.parse(
      readFileSync(
        new URL("./browser-shard-weights.json", import.meta.url),
        "utf8",
      ),
    )[app]?.[process.env.E2E_TIER || "critical"] ?? {};
  const files = shardFiles(
    specFiles(resolve(directory)),
    weights,
    Number(part),
    Number(total),
  );
  console.log(`CI: ${app} shard ${part}/${total} runs ${files.join(", ")}`);
  const list = join(mkdtempSync(join(tmpdir(), "browser-shard-")), "tests.txt");
  writeFileSync(list, `${files.join("\n")}\n`);
  return [`--test-list=${list}`];
}

if (task === "browser") {
  const shard = shardArguments();
  application("apps/trackmap", "build");
  application("apps/trackmap", "test:browser");
  if (!selectedBrowser || part === "1")
    application("apps/jp", "test:e2e:coverage");
  application("apps/jp", "test:e2e", undefined, shard);
  application("apps/toolbar", "build");
  // The list reporter records each test's duration for browser-shard-weights.json.
  application("apps/toolbar", "test:e2e", undefined, [
    "--reporter=github,list",
    ...shard,
  ]);
  application("apps/home", "build");
  application("apps/home", "test:worker");
} else {
  // One repository-wide Prettier check covers every workspace.
  if (task === "lint") run("bun", ["run", "format:check"]);
  if (task === "test")
    run("node", [
      "--test",
      "scripts/public-source.test.mjs",
      "scripts/workspace.test.mjs",
      "scripts/ci-scope.test.mjs",
      "scripts/format.test.mjs",
      "scripts/release-scope.test.mjs",
      "scripts/release-vercel.test.mjs",
      "scripts/release-vercel-ci.test.mjs",
      "scripts/vercel-ignore-build.test.mjs",
    ]);
  const packages = scope.packages;
  if (packages.length)
    run(resolve("node_modules/.bin/turbo"), [
      "run",
      task,
      ...(task === "typecheck" ? ["check-types", "types:check"] : []),
      "--concurrency=2",
      ...packages.map((item) => `--filter=${item.name}`),
    ]);
  if (task === "build") {
    application("apps/home", "build:card");
    application("apps/toolbar", "worker:check");
    // Exercise immutable asset paths separately from the unversioned fixture
    // builds. This checks packaging integrity; it never qualifies a release.
    const toolbarVersion = {
      GITHUB_SHA: process.env.GITHUB_SHA || "0".repeat(40),
    };
    application("apps/toolbar", "build", toolbarVersion);
    application("apps/toolbar", "build:vercel", toolbarVersion);
    if (affected("apps/toolbar"))
      run(
        "bun",
        ["run", "deploy:vercel", "--dry-run"],
        resolve("apps/toolbar"),
        toolbarVersion,
      );
  }
}
