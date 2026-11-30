import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  RELEASE_STEPS,
  githubApi,
  needsReview,
  previousWorkflowRelease,
  releaseArguments,
  requireReleaseChecks,
  validateReleaseEvent,
} from "./require-release-checks.mjs";
import { hasNoPendingMigrations } from "./require-no-pending-migrations.mjs";
import { requireBrowserSuites } from "./require-browser-suites.mjs";
import { requireIosNative } from "./require-ios-native.mjs";

const sha = "a".repeat(40);
const head = "b".repeat(40);
// The commit production runs before the release.
const base = "c".repeat(40);
const repo = "bentbrain/bent-mono";
const workflow = {
  id: 12,
  path: ".github/workflows/quality.yml",
  state: "active",
};
const run = {
  id: 23,
  head_sha: sha,
  head_branch: "main",
  event: "push",
  path: workflow.path,
  workflow_id: workflow.id,
  repository: { full_name: repo },
  head_repository: { full_name: repo },
  status: "completed",
  conclusion: "success",
  run_attempt: 2,
};
const names = [
  "lint",
  "typecheck",
  "test",
  "knip",
  "build",
  "test:integration",
  "browser",
  "public-source",
  "secret-scan",
  "dependencies",
  "CodeQL",
  "fitness-ios",
  "fitness-ios-native",
  "Release qualification",
];
const qualitySource = () =>
  readFile(
    new URL("../.github/workflows/quality.yml", import.meta.url),
    "utf8",
  );
const qualityJob = (source, name) =>
  source.split(`\n  ${name}:\n`)[1]?.split(/^  [a-z][a-z0-9-]*:$/m)[0];
// Reads a job's `needs` as a flow list, a block list or a single job.
const jobDependencies = (job) => {
  const match = job.match(
    /^    needs:(?: \[([^\]]+)\]$| (\S+)$|\n((?:      - \S+\n)+))/m,
  );
  if (!match) return undefined;
  if (match[3])
    return [...match[3].matchAll(/^      - (\S+)$/gm)].map((item) => item[1]);
  return (match[1] ?? match[2]).split(",").map((value) => value.trim());
};

test("the production aggregate depends on every Quality job and runs after failures", async () => {
  const source = await qualitySource();
  const declared = [
    ...source.split("\njobs:\n")[1].matchAll(/^  ([a-z][a-z0-9-]*):$/gm),
  ].map((match) => match[1]);
  const aggregate = qualityJob(source, "release-qualification");
  assert.ok(aggregate?.includes("    if: always()"));
  const dependencies = jobDependencies(aggregate);
  assert.deepEqual(dependencies, [
    "checks",
    "browser",
    "public-source",
    "secrets",
    "dependencies",
    "codeql",
    "fitness-ios",
    "fitness-ios-native",
  ]);
  const browserDependencies = jobDependencies(qualityJob(source, "browser"));
  assert.deepEqual(browserDependencies, ["ci-scope", "browser-suite"]);
  const nativeDependencies = jobDependencies(
    qualityJob(source, "fitness-ios-native"),
  );
  assert.deepEqual(nativeDependencies, [
    "ci-scope",
    "fitness-ios-native-suite",
  ]);
  assert.deepEqual(
    [
      ...new Set([
        ...dependencies,
        ...browserDependencies,
        ...nativeDependencies,
      ]),
    ].sort(),
    declared.filter((name) => name !== "release-qualification").sort(),
  );
  assert.ok(
    aggregate.includes(
      'Object.values(jobs).some(job => job.result !== "success")',
    ),
  );
  assert.ok(aggregate.includes('"fitness-ios", "fitness-ios-native"];'));
  assert.ok(!source.includes("codeql-swift"));
});

test("one CI scope job selects the browser suites and the native iPhone suite", async () => {
  const source = await qualitySource();
  const scope = qualityJob(source, "ci-scope");
  assert.match(scope, /^    name: Select CI scope$/m);
  assert.ok(
    scope.includes("ios_native: ${{ steps.scope.outputs.ios_native }}"),
  );
  assert.ok(scope.includes("run: node scripts/ci-scope.mjs"));
  assert.ok(!source.includes("browser-scope"));
  const suite = qualityJob(source, "browser-suite");
  assert.ok(
    suite.includes(
      "    needs: ci-scope\n    if: needs.ci-scope.outputs.has_work == 'true'\n",
    ),
  );
  const native = qualityJob(source, "fitness-ios-native-suite");
  assert.ok(
    native.includes(
      "    needs: ci-scope\n    if: needs.ci-scope.outputs.ios_native == 'true'\n    runs-on: macos-26\n    timeout-minutes: 20\n",
    ),
  );
  assert.ok(native.includes("run: node scripts/roundtrip.mjs"));
  assert.ok(!native.includes("flows.mjs"));
  const gate = qualityJob(source, "fitness-ios-native");
  assert.match(gate, /^    name: fitness-ios-native$\n    if: always\(\)$/m);
  assert.ok(gate.includes("runs-on: ubuntu-latest"));
  assert.ok(
    gate.includes("IOS_NATIVE: ${{ needs.ci-scope.outputs.ios_native }}"),
  );
  assert.ok(
    gate.includes("SUITE_RESULT: ${{ needs.fitness-ios-native-suite.result }}"),
  );
  assert.ok(gate.includes("run: node scripts/require-ios-native.mjs"));
});

test("the required native iPhone check admits a passed suite or an intentionally skipped one", () => {
  assert.match(
    requireIosNative({
      SCOPE_RESULT: "success",
      IOS_NATIVE: "true",
      SUITE_RESULT: "success",
    }),
    /passed/,
  );
  assert.match(
    requireIosNative({
      SCOPE_RESULT: "success",
      IOS_NATIVE: "false",
      SUITE_RESULT: "skipped",
    }),
    /not selected/,
  );
  for (const scope of ["success", "failure", "cancelled", "skipped", ""]) {
    for (const selected of ["true", "false", "", "TRUE"]) {
      for (const suite of ["success", "failure", "cancelled", "skipped", ""]) {
        const admitted =
          scope === "success" &&
          ((selected === "true" && suite === "success") ||
            (selected === "false" && suite === "skipped"));
        const check = () =>
          requireIosNative({
            SCOPE_RESULT: scope,
            IOS_NATIVE: selected,
            SUITE_RESULT: suite,
          });
        if (admitted) assert.doesNotThrow(check);
        else assert.throws(check);
      }
    }
  }
});

const verifySource = () =>
  readFile(
    new URL("../.github/workflows/fitness-ios-verify.yml", import.meta.url),
    "utf8",
  );
test("Fitness iOS Verification runs every native check in parallel jobs with pinned actions", async () => {
  const source = await verifySource();
  const pinned = await qualitySource();
  for (const [, action, ref] of source.matchAll(/uses: ([^@\s]+)@(\S+)/g)) {
    assert.match(ref, /^[a-f0-9]{40}$/, action);
    assert.ok(
      pinned.includes(`uses: ${action}@${ref}`) ||
        ((action === "github/codeql-action/init" ||
          action === "github/codeql-action/analyze") &&
          pinned.includes(`@${ref}`)) ||
        // The flow shards download the flow build; Quality has no artifact to download. v4.3.0.
        (action === "actions/download-artifact" &&
          ref === "d3f86a106a0bac45b974a628896c90dbdf5c8093"),
      action,
    );
  }
  assert.ok(
    source.startsWith(
      'name: Fitness iOS Verification\non:\n  workflow_dispatch:\n  schedule:\n    - cron: "0 17 * * *"\n  push:\n    branches: [main]\n',
    ),
  );
  assert.ok(
    source.includes(
      "permissions:\n  contents: read\nconcurrency:\n  group: fitness-ios-verify-${{ github.ref }}\n  cancel-in-progress: true\n",
    ),
  );
  const checkouts = source.match(/uses: actions\/checkout@/g).length;
  assert.equal(
    source.match(
      /uses: actions\/checkout@\S+\n        with:\n          persist-credentials: false\n/g,
    ).length,
    checkouts,
  );
  // Every expression in a shell step arrives through env.
  for (const block of source.split(/\n\s+- /)) {
    const script = block.match(/run: ([\s\S]*)/)?.[1];
    if (script) assert.ok(!script.includes("${{"), block);
  }
  const declared = [
    ...source.split("\njobs:\n")[1].matchAll(/^  ([a-z][a-z0-9-]*):$/gm),
  ].map((match) => match[1]);
  assert.deepEqual(declared, [
    "codeql-swift-build",
    "codeql-swift-app",
    "codeql-swift-modules",
    "codeql-swift-tools",
    "production-build",
    "simulator-build",
    "simulator-flow",
    "verification",
  ]);
  const job = (name) => qualityJob(source, name);
  const replay =
    "    needs: codeql-swift-build\n    runs-on: macos-26\n    timeout-minutes: 25\n";
  for (const [name, scope, traces, head] of [
    ["codeql-swift-app", "app", ["native.mjs replay-swift app"], replay],
    [
      "codeql-swift-modules",
      "modules",
      ["native.mjs replay-swift modules"],
      replay,
    ],
    [
      "codeql-swift-tools",
      "tools",
      ["native.mjs replay-swift seeder", "native.mjs core-build"],
      "    runs-on: macos-26\n    timeout-minutes: 27\n",
    ],
  ]) {
    const codeql = job(name);
    assert.ok(
      codeql.includes(`    name: CodeQL Swift (${scope})\n${head}`),
      name,
    );
    assert.match(
      codeql,
      /^    permissions:\n      contents: read\n(      #.*\n)?      security-events: read\n    steps:\n/m,
    );
    assert.ok(codeql.includes('CODEQL_ACTION_DIFF_INFORMED_QUERIES: "false"'));
    assert.ok(codeql.includes('CODEQL_ACTION_OVERLAY_ANALYSIS: "false"'));
    assert.ok(
      codeql.includes(
        "languages: swift\n          build-mode: manual\n          queries: security-extended,security-and-quality\n",
      ),
    );
    assert.ok(codeql.includes("--install-rosetta"));
    assert.ok(
      codeql.includes(
        `category: fitness-codeql-swift-${scope}\n          output: \${{ runner.temp }}/codeql-swift-results\n          upload: never\n          upload-database: false\n`,
      ),
    );
    assert.ok(
      codeql.includes(
        "CODEQL_LANGUAGES: swift\n        run: node scripts/check-sarif.mjs\n",
      ),
    );
    assert.ok(
      codeql.includes(
        `node scripts/codeql-coverage.mjs --scope ${scope} "$RUNNER_TEMP/codeql_databases/swift"`,
      ),
    );
    assert.ok(
      codeql.includes(
        `        if: always()\n        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02\n        with:\n          name: codeql-swift-${scope}-original-sarif\n          path: \${{ runner.temp }}/codeql-swift-results/*.sarif\n          if-no-files-found: error\n          retention-days: 90\n`,
      ),
    );
    assert.ok(codeql.includes(`name: codeql-swift-${scope}-extractor-logs`));
    // Every trace runs after init and before the single analysis, in order.
    const positions = traces.map((trace) =>
      codeql.indexOf(`run: time node scripts/${trace}\n`),
    );
    assert.ok(
      positions.every(
        (position) => position > codeql.indexOf("codeql-action/init@"),
      ),
      name,
    );
    assert.deepEqual(
      [...positions].sort((x, y) => x - y),
      positions,
      name,
    );
    assert.ok(
      positions.at(-1) < codeql.indexOf("codeql-action/analyze@"),
      name,
    );
    assert.equal(
      codeql.match(/codeql-action\/(init|analyze)@/g).length,
      2,
      name,
    );
  }
  // One job builds the production app for the app and modules jobs: one unoptimised arm64 Simulator slice without a dSYM.
  const codeqlBuild = job("codeql-swift-build");
  assert.ok(
    codeqlBuild.includes(
      "    name: CodeQL Swift build\n    runs-on: macos-26\n    timeout-minutes: 20\n",
    ),
  );
  assert.ok(codeqlBuild.includes("APP_VARIANT: production"));
  assert.ok(codeqlBuild.includes('SKIP_BUNDLING: "1"'));
  assert.ok(
    codeqlBuild.includes(
      "          XCODEBUILD_SETTINGS: >-\n" +
        "            CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO\n" +
        "            ARCHS=arm64 ONLY_ACTIVE_ARCH=YES\n" +
        "            SWIFT_COMPILATION_MODE=wholemodule SWIFT_PRECOMPILE_BRIDGING_HEADER=NO\n" +
        "            SWIFT_OPTIMIZATION_LEVEL=-Onone GCC_OPTIMIZATION_LEVEL=0\n" +
        "            DEBUG_INFORMATION_FORMAT=dwarf\n",
    ),
  );
  assert.ok(
    codeqlBuild.includes(
      "run: |\n          node scripts/native.mjs prebuild\n          node scripts/native.mjs build\n",
    ),
  );
  assert.ok(!codeqlBuild.includes("codeql-action/"));
  assert.ok(
    codeqlBuild.includes(
      'printf \'%s\\n%s\\n\' "$GITHUB_WORKSPACE" "$NATIVE_BUILD_DIR" > "$NATIVE_BUILD_DIR/paths.txt"\n',
    ),
  );
  assert.ok(
    codeqlBuild.includes(
      "          name: fitness-ios-codeql-build\n          path: |\n" +
        "            ${{ runner.temp }}/fitness-ios-codeql-build.tar\n            ${{ runner.temp }}/fitness-ios-codeql-project.tar\n" +
        "          if-no-files-found: error\n",
    ),
  );
  assert.ok(
    codeqlBuild.includes("--exclude='fitness-ios/app/SDKStatCaches.noindex'"),
  );
  // The app and modules jobs replay that build's logged commands at the same paths, after init and before analysis.
  for (const name of ["codeql-swift-app", "codeql-swift-modules"]) {
    const body = job(name);
    assert.ok(!/native\.mjs (prebuild|build)\n/.test(body), name);
    assert.ok(!body.includes("XCODEBUILD_SETTINGS"), name);
    assert.ok(
      body.includes(
        "uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093\n        with:\n          name: fitness-ios-codeql-build\n",
      ),
      name,
    );
    const unpack = body.indexOf("name: Unpack the production build\n");
    assert.ok(unpack > 0 && unpack < body.indexOf("codeql-action/init@"), name);
    assert.ok(
      body.includes(
        'if [ "$(cat "$NATIVE_BUILD_DIR/paths.txt")" != "$expected" ]; then\n',
      ),
      name,
    );
    // The SDK stat caches hold the build runner's file IDs, so each job makes them again before the replay.
    const statCaches = body.indexOf(
      "grep -h '^ClangStatCache ' \"$NATIVE_BUILD_DIR/app-build.log\"",
    );
    assert.ok(
      statCaches > 0 && statCaches < body.indexOf("codeql-action/init@"),
      name,
    );
  }
  assert.ok(
    job("codeql-swift-app").includes(
      '--scope app "$RUNNER_TEMP/codeql_databases/swift" "$NATIVE_BUILD_DIR/app"\n',
    ),
  );
  assert.ok(
    job("codeql-swift-modules").includes(
      '--scope modules "$RUNNER_TEMP/codeql_databases/swift"\n',
    ),
  );
  // The tools job builds the seeder untraced, then traces it and the module's package into one database.
  const tools = job("codeql-swift-tools");
  assert.ok(
    tools.indexOf("run: node scripts/native.mjs seeder\n") <
      tools.indexOf("codeql-action/init@"),
  );
  assert.ok(!tools.includes("./.github/actions/setup"));
  assert.ok(tools.includes("uses: actions/setup-node@"));
  // The production build job runs the rest of Quality's native suite on the arm64 production app.
  const production = job("production-build");
  assert.ok(
    production.includes(
      "    name: Production build\n    runs-on: macos-26\n    timeout-minutes: 20\n",
    ),
  );
  assert.ok(
    production.includes(
      "    env:\n      APP_VARIANT: production\n      XCODEBUILD_SETTINGS: ARCHS=arm64 ONLY_ACTIVE_ARCH=YES\n",
    ),
  );
  const order = (body, runs) => {
    const positions = runs.map((run) => body.indexOf(`run: ${run}\n`));
    assert.ok(
      positions.every((position) => position > 0),
      runs.join(),
    );
    assert.deepEqual(
      [...positions].sort((x, y) => x - y),
      positions,
    );
  };
  order(production, [
    "node scripts/native.mjs prebuild",
    "node scripts/native.mjs build",
    "node scripts/native.mjs artifact",
    "node scripts/native.mjs lint",
    "node scripts/native.mjs core-test",
    "node scripts/roundtrip.mjs",
  ]);
  assert.ok(
    production.indexOf("name: Install verified SwiftLint\n") <
      production.indexOf("run: node scripts/native.mjs lint\n"),
  );
  assert.ok(
    production.indexOf("name: Start a temporary Postgres\n") <
      production.indexOf("run: node scripts/roundtrip.mjs\n"),
  );
  // One job builds the development app and the seeder for every flow shard.
  const build = job("simulator-build");
  assert.ok(
    build.includes(
      "    name: Simulator flow build\n    runs-on: macos-26\n    timeout-minutes: 20\n",
    ),
  );
  assert.match(
    build,
    /^      XCODEBUILD_SETTINGS: >-\n        ARCHS=arm64 ONLY_ACTIVE_ARCH=YES\n/m,
  );
  order(build, ["node scripts/flows.mjs --build-only"]);
  assert.ok(
    build.includes(
      "app/Build/Products/Release-iphonesimulator/bentFitnessDev.app \\\n            seeder/Build/Products\n",
    ),
  );
  assert.ok(
    build.includes(
      "          name: fitness-ios-sim-build\n          path: ${{ runner.temp }}/fitness-ios-sim-build.tar\n          if-no-files-found: error\n",
    ),
  );
  const flows = job("simulator-flow");
  assert.ok(
    flows.includes(
      "    name: Simulator flow (${{ matrix.label }})\n    needs: simulator-build\n    runs-on: macos-26\n    # Room for two attempts on new Simulators, with cleanup, inside the limit.\n    timeout-minutes: 25\n",
    ),
  );
  for (const [label, flow] of [
    ["denied", "testDeniedHealthAccessSendsNothing"],
    ["allowed", "testAllowedHealthAccessSyncsTheSeededHistory"],
    ["partial", "testPartialHealthAccessHoldsRunsWithoutDistance"],
  ]) {
    assert.ok(
      flows.includes(
        `          - label: ${label}\n            flow: ${flow}\n`,
      ),
    );
  }
  // The flow's time budget ends 22.5 minutes after the job started, and the two steps after it
  // take at most a minute each, so the 25-minute limit never cuts an attempt, its cleanup or
  // a failed flow's upload short, however long setup takes.
  const started = flows.indexOf(
    'echo "FLOW_JOB_STARTED=$(date +%s)" >> "$GITHUB_ENV"\n',
  );
  assert.ok(started > 0 && started < flows.indexOf("uses: actions/checkout@"));
  assert.ok(
    flows.includes(
      "FLOW: ${{ matrix.flow }}\n        run: |\n          budget=$((FLOW_JOB_STARTED + 1350 - $(date +%s)))\n",
    ),
  );
  assert.ok(
    flows.includes(
      "      - name: Retain the Simulator flow results\n        if: failure()\n        timeout-minutes: 1\n",
    ),
  );
  assert.ok(
    flows.includes(
      "      - name: Stop Postgres\n        if: always()\n        timeout-minutes: 1\n",
    ),
  );
  assert.ok(
    flows.includes(
      '          FITNESS_FLOW_BUDGET_SECONDS="$budget" node scripts/flows.mjs --prebuilt "$FLOW"\n',
    ),
  );
  // No flow shard builds the app or runs the module's checks; each runs the flow build's app and seeder.
  assert.ok(
    !/native\.mjs (prebuild|build|seeder|lint|core-test)\n|roundtrip\.mjs/.test(
      flows,
    ),
  );
  assert.ok(flows.includes("          name: fitness-ios-sim-build\n"));
  const unpack = flows.indexOf(
    "name: Unpack the built app and the seeder's test products\n",
  );
  assert.ok(
    unpack > 0 &&
      unpack < flows.indexOf('node scripts/flows.mjs --prebuilt "$FLOW"'),
  );
  const aggregate = job("verification");
  assert.ok(
    aggregate.includes(
      "    name: Fitness iOS verification\n    if: always()\n",
    ),
  );
  assert.deepEqual(
    jobDependencies(aggregate),
    declared.filter((name) => name !== "verification"),
  );
  assert.ok(
    aggregate.includes(
      'const expected = ["codeql-swift-build", "codeql-swift-app", "codeql-swift-modules", "codeql-swift-tools", "production-build", "simulator-build", "simulator-flow"];',
    ),
  );
  assert.ok(
    aggregate.includes(
      'Object.values(jobs).some(job => job.result !== "success")',
    ),
  );
});

test("Fitness iOS Verification never uploads to Code Scanning and keeps each original SARIF report", async () => {
  const source = await verifySource();
  // A category uploaded from main alone would leave GitHub's CodeQL check on every pull request neutral.
  assert.ok(!source.includes("security-events: write"));
  assert.ok(!source.includes("codeql-action/upload-sarif"));
  assert.ok(!/^\s*upload: (?!never$)/m.test(source));
  const analyses = [
    ...source.matchAll(
      /uses: github\/codeql-action\/analyze@\S+\n        with:\n((?:          .*\n)+)/g,
    ),
  ];
  assert.equal(analyses.length, 3);
  for (const [, inputs] of analyses) {
    assert.match(inputs, /^          upload: never$/m);
    assert.match(inputs, /^          upload-database: false$/m);
    assert.match(
      inputs,
      /^          output: \$\{\{ runner\.temp \}\}\/codeql-swift-results$/m,
    );
  }
  assert.ok(!/^\s*upload-database: (?!false$)/m.test(source));
  assert.equal(
    source.match(/uses: github\/codeql-action\/analyze@/g).length,
    3,
  );
  assert.equal(
    source.match(/run: node scripts\/check-sarif\.mjs\n/g).length,
    3,
  );
  assert.equal(
    source.match(/name: codeql-swift-(app|modules|tools)-original-sarif\n/g)
      .length,
    3,
  );
});

const timeouts = (source, name) => {
  const body = qualityJob(source, name);
  return {
    body,
    minutes: Number(body?.match(/^    timeout-minutes: (\d+)$/m)?.[1]),
  };
};
test("every Quality job stops within 20 minutes and the longest job chain stays under 30", async () => {
  const source = await qualitySource();
  const declared = [
    ...source.split("\njobs:\n")[1].matchAll(/^  ([a-z][a-z0-9-]*):$/gm),
  ].map((match) => match[1]);
  const limits = Object.fromEntries(
    declared.map((name) => [name, timeouts(source, name)]),
  );
  for (const [name, { minutes }] of Object.entries(limits)) {
    assert.ok(
      Number.isInteger(minutes) && minutes > 0 && minutes <= 20,
      `${name} needs a job timeout of at most 20 minutes`,
    );
  }
  assert.equal(limits["browser-suite"].minutes, 15);
  const needs = (body) => jobDependencies(body) ?? [];
  const longest = (name) =>
    limits[name].minutes +
    Math.max(0, ...needs(limits[name].body).map(longest));
  assert.ok(
    longest("release-qualification") < 30,
    `The longest Quality chain takes ${longest("release-qualification")} minutes`,
  );
});
test("Fitness iOS Verification fits five macOS runners and keeps every job short", async () => {
  const source = await verifySource();
  const declared = [
    ...source.split("\njobs:\n")[1].matchAll(/^  ([a-z][a-z0-9-]*):$/gm),
  ].map((match) => match[1]);
  const needs = (body) => jobDependencies(body) ?? [];
  const jobs = Object.fromEntries(
    declared.map((name) => {
      const body = qualityJob(source, name);
      const shards = [
        ...(body.split("\n        include:\n")[1] ?? "").matchAll(
          /^          - label: (\S+)\n/gm,
        ),
      ].length;
      const minutes = Number(body.match(/^    timeout-minutes: (\d+)$/m)?.[1]);
      assert.ok(
        Number.isInteger(minutes) && minutes > 0,
        `${name} needs a fixed job timeout`,
      );
      return [
        name,
        {
          macos: /^    runs-on: macos-/m.test(body),
          runners: Math.max(1, shards),
          minutes,
          needs: needs(body),
        },
      ];
    }),
  );
  // The tools job stops at 27 minutes, the jobs that wait for a build at 25 and the builds at 20.
  const limit = (name) =>
    name === "codeql-swift-tools" ? 27 : jobs[name].needs.length ? 25 : 20;
  for (const name of declared.filter((name) => jobs[name].macos))
    assert.ok(jobs[name].minutes <= limit(name), `${name} runs too long`);
  // The jobs that start at once fit the five macOS runners.
  const first = declared.filter(
    (name) => jobs[name].macos && jobs[name].needs.length === 0,
  );
  assert.deepEqual(first, [
    "codeql-swift-build",
    "codeql-swift-tools",
    "production-build",
    "simulator-build",
  ]);
  assert.ok(first.reduce((total, name) => total + jobs[name].runners, 0) <= 5);
  // The flows wait only for the flow build, and the app and modules CodeQL jobs only for theirs.
  assert.deepEqual(jobs["simulator-flow"].needs, ["simulator-build"]);
  assert.deepEqual(jobs["codeql-swift-app"].needs, ["codeql-swift-build"]);
  assert.deepEqual(jobs["codeql-swift-modules"].needs, ["codeql-swift-build"]);
  assert.equal(jobs["simulator-flow"].runners, 3);
  assert.ok(!source.includes("max-parallel"));
  assert.deepEqual(
    jobs.verification.needs,
    declared.filter((name) => jobs[name].macos),
  );
  assert.equal(jobs.verification.macos, false);
  assert.equal(jobs.verification.minutes, 2);
  // Every job running to its limit: a build, then a flow or a CodeQL replay, then the aggregate.
  const worst = (name) =>
    jobs[name].minutes + Math.max(0, ...jobs[name].needs.map(worst));
  assert.equal(worst("verification"), 47);
});

test("the required browser aggregate only admits successful work or an intentional empty matrix", async () => {
  const source = await qualitySource();
  const job = qualityJob(source, "browser");
  assert.match(job, /^    name: browser$\n    if: always\(\)$/m);
  assert.ok(
    job.includes("BROWSER_MATRIX: ${{ needs.ci-scope.outputs.matrix }}"),
  );
  assert.ok(job.includes("run: node scripts/require-browser-suites.mjs"));
  assert.ok(
    qualityJob(source, "browser-suite").includes("name: ${{ matrix.name }}"),
  );

  const env = {
    SCOPE_RESULT: "success",
    HAS_WORK: "false",
    SUITE_RESULT: "skipped",
    BROWSER_MATRIX: JSON.stringify({ include: [] }),
  };
  let lookups = 0;
  const readJobs = () => {
    lookups++;
    return [];
  };
  assert.equal(
    requireBrowserSuites(env, readJobs),
    "No browser suites selected.",
  );
  for (const override of [
    { SCOPE_RESULT: "failure" },
    { SCOPE_RESULT: "skipped" },
    { SUITE_RESULT: "failure" },
    { SUITE_RESULT: "success" },
    { HAS_WORK: "" },
    { HAS_WORK: "true" },
    { BROWSER_MATRIX: "{}" },
    { BROWSER_MATRIX: '{"include":[{}]}' },
  ]) {
    assert.throws(() =>
      requireBrowserSuites({ ...env, ...override }, readJobs),
    );
  }
  assert.equal(
    lookups,
    0,
    "An empty or invalid plan does not query the Actions API.",
  );
});

test("a successful matrix summary still requires one completed success for every shard", () => {
  const include = ["Browser jp (1/2)", "Browser jp (2/2)"].map((name) => ({
    name,
  }));
  const env = {
    SCOPE_RESULT: "success",
    HAS_WORK: "true",
    SUITE_RESULT: "success",
    BROWSER_MATRIX: JSON.stringify({ include }),
    GITHUB_RUN_ID: "23",
  };
  const [first, second] = include.map(({ name }) => ({
    name,
    run_id: 23,
    status: "completed",
    conclusion: "success",
  }));
  assert.equal(
    requireBrowserSuites(env, () => [first, second]),
    "All 2 selected browser jobs passed.",
  );
  assert.throws(() => requireBrowserSuites(env, () => [first]), /found 0/);
  assert.throws(
    () => requireBrowserSuites(env, () => [first, second, second]),
    /found 2/,
  );
  for (const override of [
    { conclusion: "cancelled" },
    { conclusion: "failure" },
    { conclusion: "skipped" },
    { status: "in_progress", conclusion: null },
    { run_id: 22 },
  ]) {
    assert.throws(
      () =>
        requireBrowserSuites(env, () => [first, { ...second, ...override }]),
      /Browser jp \(2\/2\) did not pass/,
    );
  }
  for (const result of ["failure", "cancelled", "skipped"])
    assert.throws(
      () =>
        requireBrowserSuites({ ...env, SUITE_RESULT: result }, () => [
          first,
          second,
        ]),
      /validation incomplete/,
    );
});
test("only the pinned Wrangler no-pending result permits the migration-free release route", () => {
  assert.equal(
    hasNoPendingMigrations(
      "Resource location: remote\n\n✅ No migrations to apply!\n",
    ),
    true,
  );
  for (const output of [
    "",
    "No migrations to apply",
    "│ No migrations to apply! │",
    "0004_pending.sql",
    "✅ No migrations to apply!\n✅ No migrations to apply!",
  ]) {
    assert.equal(hasNoPendingMigrations(output), false);
  }
});
test("JP rejects untrusted workflow-run heads before checkout in the protected job", async () => {
  const source = await readFile(
    new URL("../.github/workflows/deploy-jp.yml", import.meta.url),
    "utf8",
  );
  const condition = source.split("    if: >-\n")[1]?.split("    runs-on:")[0];
  assert.ok(condition?.includes("github.repository == 'bentbrain/bent-mono'"));
  assert.ok(condition?.includes("github.ref == 'refs/heads/main'"));
  assert.ok(condition?.includes("github.event.workflow_run.event == 'push'"));
  assert.ok(
    condition?.includes(
      "github.event.workflow_run.head_repository.full_name == 'bentbrain/bent-mono'",
    ),
  );
});
function fixture(change = () => {}) {
  const data = {
    main: { object: { sha } },
    workflow: structuredClone(workflow),
    runs: [structuredClone(run)],
    jobs: names.map((name) => ({
      name,
      head_sha: sha,
      status: "completed",
      conclusion: "success",
    })),
    pulls: [
      {
        number: 2,
        merged_at: "2026-11-05T00:00:00Z",
        merge_commit_sha: sha,
        base: { ref: "main", repo: { full_name: repo } },
        head: { sha: head, repo: { full_name: repo } },
      },
    ],
    checks: [
      {
        name: "CodeQL",
        app: { slug: "github-advanced-security" },
        head_sha: head,
        status: "completed",
        conclusion: "success",
      },
    ],
    statuses: [
      {
        context: "Independent review",
        state: "success",
        target_url: `https://github.com/${repo}/pull/2#issuecomment-123`,
      },
    ],
    files: [{ filename: "apps/fitness/src/server/devices.ts" }],
    finalRun: structuredClone(run),
    // The commits after production, oldest first, ending with the release.
    compare: {
      status: "ahead",
      merge_base_commit: { sha: base },
      total_commits: 1,
      commits: [{ sha }],
    },
    // Earlier commits in the release, and their pull requests by number and head.
    commitPulls: {},
    // The files of a commit with no merged PR, read only for such a commit.
    commitFiles: {
      [sha]: [{ filename: "apps/fitness/src/server/devices.ts" }],
    },
    pullFiles: {},
    headChecks: {},
    headStatuses: {},
    // release-reviews.json at the release commit, and the fix PRs it names.
    reviewRecord: { reviews: [] },
    fixPulls: {},
    fixCompare: {},
  };
  change(data);
  let mainCalls = 0;
  let qualityLists = 0;
  const api = async (path) => {
    api.paths.push(path);
    if (path.endsWith("/git/ref/heads/main"))
      return data.changedMain && ++mainCalls > 1 ? data.changedMain : data.main;
    if (path.endsWith("/workflows/quality.yml")) return data.workflow;
    // A later listing answers with the runs that appeared while qualification was under way.
    if (path.includes("/workflows/12/runs?"))
      return {
        workflow_runs: (++qualityLists > 1 && data.laterRuns) || data.runs,
      };
    if (path.includes("/attempts/2/jobs?")) return { jobs: data.jobs };
    if (path.includes(`/contents/release-reviews.json?ref=${sha}`))
      return {
        type: "file",
        encoding: "base64",
        content: Buffer.from(JSON.stringify(data.reviewRecord)).toString(
          "base64",
        ),
      };
    const fixPull = /\/pulls\/(\d+)$/.exec(path)?.[1];
    if (fixPull) return data.fixPulls[fixPull];
    const fixMerge =
      /\/compare\/([a-f0-9]{40})\.\.\.[a-f0-9]{40}\?per_page=1$/.exec(
        path,
      )?.[1];
    if (fixMerge)
      return (
        data.fixCompare[fixMerge] ?? {
          status: "ahead",
          merge_base_commit: { sha: fixMerge },
        }
      );
    if (path.includes("/compare/")) {
      const page = Number(/[?&]page=(\d+)/.exec(path)[1]);
      return {
        ...data.compare,
        commits: data.compare.commits.slice((page - 1) * 100, page * 100),
      };
    }
    const commit = /\/commits\/([a-f0-9]{40})[/?]/.exec(path)?.[1];
    const number = Number(/\/pulls\/(\d+)\/files\?/.exec(path)?.[1]);
    if (path.includes("/check-runs?"))
      return { check_runs: data.headChecks[commit] ?? data.checks };
    if (number && number !== 2) return data.pullFiles[number];
    if (path.includes("/pulls/2/files?")) return data.files;
    if (path.includes("/pulls?")) return data.commitPulls[commit] ?? data.pulls;
    if (path.includes("/statuses?"))
      return data.headStatuses[commit] ?? data.statuses;
    if (commit in data.commitFiles) return { files: data.commitFiles[commit] };
    if (path.endsWith("/actions/runs/23")) return data.finalRun;
    throw new Error(`Unexpected qualification request: ${path}`);
  };
  api.paths = [];
  return api;
}
const releaseChecks = (api, previous = base) =>
  requireReleaseChecks(sha, api, { previous });
const appFile = [{ filename: "apps/fitness/src/routes/today.tsx" }];
// Adds a commit before the release commit.
function addCommit(d, commit) {
  d.compare.commits.splice(-1, 0, { sha: commit });
  d.compare.total_commits++;
}
// Adds a pull request merged before the release, reviewed and passing CodeQL unless told otherwise.
function addPull(
  d,
  { number, commit, prHead, files = appFile, reviewed = true, codeql = true },
) {
  addCommit(d, commit);
  d.commitPulls[commit] = [
    {
      ...structuredClone(d.pulls[0]),
      number,
      merge_commit_sha: commit,
      head: { sha: prHead, repo: { full_name: repo } },
    },
  ];
  d.pullFiles[number] = files;
  d.headChecks[prHead] = [
    {
      ...d.checks[0],
      head_sha: prHead,
      conclusion: codeql ? "success" : "failure",
    },
  ];
  d.headStatuses[prHead] = reviewed
    ? [
        {
          ...d.statuses[0],
          target_url: `https://github.com/${repo}/pull/${number}#issuecomment-9`,
        },
      ]
    : [];
}
// Adds a commit pushed straight to main, with no pull request.
function addPush(d, commit, files) {
  addCommit(d, commit);
  d.commitPulls[commit] = [];
  d.commitFiles[commit] = files;
}
test("qualifies exact successful main and reviewed merged PR using the latest run attempt", async () => {
  const api = fixture();
  assert.deepEqual(await releaseChecks(api), {
    sha,
    qualityRunId: 23,
    qualityAttempt: 2,
    pullRequest: 2,
    previous: base,
    pullRequests: [2],
  });
  // The Quality run is read and listed again after every other inspection, and main is read last.
  assert.deepEqual(
    api.paths.slice(-3).map((path) => path.replace(/runs\?.*$/, "runs?")),
    [
      "/repos/bentbrain/bent-mono/actions/runs/23",
      "/repos/bentbrain/bent-mono/actions/workflows/12/runs?",
      "/repos/bentbrain/bent-mono/git/ref/heads/main",
    ],
  );
  // Release qualification reads only the Quality workflow's runs.
  assert.ok(!api.paths.some((path) => path.includes("fitness-ios-verify")));
});
test("a newer run or a new attempt that appears during qualification supersedes the selected run", async () => {
  const changed = {
    message: "Release qualification changed during inspection.",
  };
  const qualitySuperseded = [
    (d) => {
      d.laterRuns = [
        d.runs[0],
        {
          ...run,
          id: 24,
          status: "in_progress",
          conclusion: null,
          run_attempt: 1,
        },
      ];
    },
    (d) => {
      d.laterRuns = [d.runs[0], { ...run, id: 24, run_attempt: 1 }];
    },
    (d) => {
      d.laterRuns = [
        { ...run, run_attempt: 3, status: "queued", conclusion: null },
      ];
    },
    (d) => {
      d.laterRuns = [{ ...run, conclusion: "failure" }];
    },
    // The selected run disappears from the listing.
    (d) => {
      d.laterRuns = [{ ...run, id: 7 }];
    },
  ];
  for (const mutate of qualitySuperseded)
    await assert.rejects(releaseChecks(fixture(mutate)), changed);
  // A newer run outside the eligible set does not supersede the selected one.
  const ignored = (d) => {
    d.laterRuns = [
      d.runs[0],
      { ...run, id: 24, head_sha: head },
      { ...run, id: 25, event: "pull_request" },
      { ...run, id: 26, head_branch: "topic" },
      { ...run, id: 27, head_repository: { full_name: "fork/repo" } },
    ];
  };
  assert.deepEqual(await releaseChecks(fixture(ignored)), {
    sha,
    qualityRunId: 23,
    qualityAttempt: 2,
    pullRequest: 2,
    previous: base,
    pullRequests: [2],
  });
});
test("fails closed for stale source, newer failed runs, skipped/missing/duplicate jobs and foreign workflows", async () => {
  const mutations = [
    (d) => {
      d.main.object.sha = head;
    },
    (d) => {
      d.runs.push({ ...run, id: 24, conclusion: "failure" });
    },
    (d) => {
      d.runs[0].head_repository.full_name = "elsewhere/repo";
    },
    (d) => {
      d.workflow.state = "disabled_manually";
    },
    (d) => {
      d.jobs[0].conclusion = "skipped";
    },
    (d) => {
      d.jobs.pop();
    },
    (d) => {
      d.jobs.push(d.jobs[0]);
    },
    (d) => {
      d.jobs[0].head_sha = head;
    },
    (d) => {
      d.changedMain = { object: { sha: head } };
    },
    (d) => {
      d.finalRun.run_attempt = 3;
    },
  ];
  for (const mutate of mutations)
    await assert.rejects(releaseChecks(fixture(mutate)));
});
test("requires actual merged PR, native security publisher and successful exact-head review evidence", async () => {
  const mutations = [
    (d) => {
      d.pulls[0].merged_at = null;
    },
    (d) => {
      d.pulls.push(d.pulls[0]);
    },
    (d) => {
      d.checks[0].app.slug = "github-actions";
    },
    (d) => {
      d.checks[0].head_sha = sha;
    },
    (d) => {
      d.checks[0].conclusion = "failure";
    },
    (d) => {
      d.statuses.unshift({ ...d.statuses[0], state: "pending" });
    },
    (d) => {
      d.statuses[0].target_url =
        "https://github.com/elsewhere/repo/pull/2#review";
    },
  ];
  for (const mutate of mutations)
    await assert.rejects(releaseChecks(fixture(mutate)));
});
test("validates actual main release events without accepting fabricated push or untrusted workflow-run triggers", () => {
  const env = {
    GITHUB_ACTIONS: "true",
    GITHUB_REPOSITORY: repo,
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: sha,
    GITHUB_EVENT_NAME: "workflow_dispatch",
  };
  assert.doesNotThrow(() => validateReleaseEvent(env, { ref: "main" }, sha));
  assert.doesNotThrow(() =>
    validateReleaseEvent(env, { ref: "refs/heads/main" }, sha),
  );
  assert.throws(() =>
    validateReleaseEvent(env, { ref: "refs/tags/main" }, sha),
  );
  assert.doesNotThrow(() =>
    validateReleaseEvent(
      { ...env, GITHUB_EVENT_NAME: "workflow_run" },
      { workflow_run: run },
      sha,
    ),
  );
  assert.doesNotThrow(() => validateReleaseEvent({}, {}, sha));
  assert.throws(() =>
    validateReleaseEvent({ ...env, GITHUB_EVENT_NAME: "push" }, {}, sha),
  );
  assert.throws(() =>
    validateReleaseEvent(
      { ...env, GITHUB_REF: "refs/heads/topic" },
      { ref: "main" },
      sha,
    ),
  );
  assert.throws(() =>
    validateReleaseEvent(
      { ...env, GITHUB_EVENT_NAME: "workflow_run" },
      { workflow_run: { ...run, head_sha: head } },
      sha,
    ),
  );
  assert.throws(() =>
    validateReleaseEvent({ GITHUB_REPOSITORY: "fork/repo" }, {}, sha),
  );
});
const email = "jane.doe@example.com";
test("provider IDs used in request paths must be positive safe integers, and a bad one is never shown", async () => {
  const bad = [email, "12/../../users", 12.5, 0, -1, null];
  for (const id of bad) {
    for (const mutate of [
      (d) => {
        d.workflow.id = id;
        d.runs[0].workflow_id = id;
      },
      (d) => {
        d.runs[0].id = id;
      },
    ]) {
      await assert.rejects(
        releaseChecks(fixture(mutate)),
        (error) =>
          /^GitHub returned a malformed Quality (workflow|run) ID\.$/.test(
            error.message,
          ) && !error.message.includes(String(id)),
      );
    }
  }
});
test("the command takes --sha and either --previous or --previous-from, once each", () => {
  assert.deepEqual(releaseArguments(["--sha", sha, "--previous", base]), {
    sha,
    previous: base,
  });
  assert.deepEqual(
    releaseArguments(["--sha", sha, "--previous-from", "deploy-jp.yml"]),
    { sha, previousFrom: "deploy-jp.yml" },
  );
  for (const args of [
    [],
    ["--sha"],
    [sha],
    ["--sha", sha],
    ["--sha", sha, "--ios"],
    ["--ios", "--sha", sha],
    ["--sha", sha, "--sha", sha],
    ["--sha", sha, "extra"],
    ["--SHA", sha],
    ["--previous", base, "--sha", sha],
    ["--sha", sha, "--previous"],
    ["--sha", sha, "--previous", base, "--previous-from", "deploy-jp.yml"],
    ["--sha", sha, "--since", base],
  ]) {
    assert.throws(() => releaseArguments(args), {
      message:
        "Usage: node scripts/require-release-checks.mjs --sha <full-sha> (--previous <full-sha> | --previous-from <deploy-workflow-file>)",
    });
  }
});
test("the merged pull request number must be a positive safe integer, and a bad one is never shown", async () => {
  for (const number of ["2", email, 2.5, 0, -1, null]) {
    await assert.rejects(
      releaseChecks(
        fixture((d) => {
          d.pulls[0].number = number;
          d.statuses[0].target_url = `https://github.com/${repo}/pull/${number}#issuecomment-123`;
        }),
      ),
      (error) =>
        error.message === "GitHub returned a malformed pull request number." &&
        !error.message.includes(String(number)),
    );
  }
});
async function qualify(env, preload = []) {
  const checkout = await mkdtemp(join(tmpdir(), "release-checks-"));
  try {
    const git = (args) =>
      execFileSync(
        "git",
        [
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.invalid",
          ...args,
        ],
        { cwd: checkout, encoding: "utf8" },
      );
    git(["init", "--quiet"]);
    git(["commit", "--quiet", "--allow-empty", "-m", "test"]);
    const commit = git(["rev-parse", "HEAD"]).trim();
    return spawnSync(
      process.execPath,
      [
        ...preload,
        new URL("./require-release-checks.mjs", import.meta.url).pathname,
        "--sha",
        commit,
        "--previous",
        base,
      ],
      { cwd: checkout, encoding: "utf8", timeout: 30_000, env },
    );
  } finally {
    await rm(checkout, { recursive: true, force: true });
  }
}
test("an unreadable GitHub reply fails with a message naming only the request's label", async () => {
  const body = `<html>contact ${email} {`;
  const original = { fetch: globalThis.fetch, token: process.env.GH_TOKEN };
  globalThis.fetch = async () => new Response(body, { status: 200 });
  process.env.GH_TOKEN = "test-token";
  try {
    await assert.rejects(
      githubApi(
        `/repos/${repo}/actions/workflows/${email}/runs?per_page=100`,
        "the Quality runs",
      ),
      (error) =>
        error.message ===
        "GitHub returned an unreadable response for the Quality runs.",
    );
  } finally {
    globalThis.fetch = original.fetch;
    if (original.token === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = original.token;
  }
  // The command prints that message alone, with no stack.
  const mock = `data:text/javascript,globalThis.fetch=async()=>new Response(${encodeURIComponent(JSON.stringify(body))},{status:200})`;
  const result = await qualify(
    { PATH: process.env.PATH, GH_TOKEN: "test-token" },
    ["--import", mock],
  );
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(
    result.stderr,
    "GitHub returned an unreadable response for the main branch.\n",
  );
});
test("the local GitHub CLI fallback discards the CLI's diagnostics and shows only a fixed message", async () => {
  const bin = await mkdtemp(join(tmpdir(), "release-checks-gh-"));
  const secret = `${email} https://private.example.invalid/x?token=1`;
  try {
    for (const [script, message] of [
      [
        `echo '${secret}' >&2\nexit 1`,
        "GitHub CLI request for the main branch failed (exit 1).\n",
      ],
      [
        `echo '{${secret}'\necho '${secret}' >&2`,
        "GitHub returned an unreadable response for the main branch.\n",
      ],
    ]) {
      await writeFile(join(bin, "gh"), `#!/bin/sh\n${script}\n`, {
        mode: 0o755,
      });
      const result = await qualify({ PATH: `${bin}:${process.env.PATH}` });
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, message);
    }
  } finally {
    await rm(bin, { recursive: true, force: true });
  }
});

test("only pull requests that change application, package or release code need review evidence", async () => {
  for (const filename of [
    "apps/fitness/src/routes/privacy.tsx",
    "packages/ui/src/button.tsx",
    "products/drive/app.ts",
    "scripts/release-vercel.mjs",
    "scripts/require-release-checks.mjs",
    ".github/workflows/deploy-fitness-ios.yml",
    "AGENTS.md",
    "package.json",
    "bun.lock",
    "bunfig.toml",
    ".github/actions/setup/action.yml",
    "scripts/vercel-bun.mjs",
    "scripts/vercel-ignore-build.mjs",
    "scripts/require-no-pending-migrations.mjs",
    "deployments.json",
  ]) {
    assert.equal(
      needsReview([{ filename: "README.md" }, { filename }]),
      true,
      filename,
    );
    assert.equal(needsReview([{ filename }]), true, `${filename} alone`);
  }
  assert.equal(needsReview([]), true);
  assert.equal(
    needsReview([{ filename: "docs/new.md", status: "renamed" }]),
    true,
  );
  assert.throws(
    () => needsReview([{ filename: "" }]),
    /malformed pull request file/,
  );
  for (const filename of [
    "README.md",
    "docs/setup.md",
    ".github/workflows/quality.yml",
    "scripts/ci-scope.mjs",
    "turbo.json",
  ]) {
    assert.equal(needsReview([{ filename }]), false, filename);
  }
  assert.equal(
    needsReview([
      {
        filename: "docs/moved.md",
        previous_filename: "apps/fitness/README.md",
      },
    ]),
    true,
  );
  assert.equal(
    needsReview(
      Array.from({ length: 3000 }, (_, i) => ({ filename: `docs/${i}.md` })),
    ),
    true,
  );
  assert.equal(needsReview(null), true);
  assert.throws(
    () => needsReview([{ filename: 7 }]),
    /malformed pull request file/,
  );
  const ciOnly = (d) => {
    d.files = [
      { filename: ".github/workflows/quality.yml" },
      { filename: "README.md" },
    ];
    d.statuses = [];
  };
  assert.equal((await releaseChecks(fixture(ciOnly))).pullRequest, 2);
  const unreviewedApp = (d) => {
    d.statuses = [];
  };
  await assert.rejects(
    releaseChecks(fixture(unreviewedApp)),
    /independent review evidence/,
  );
  const ciOnlyFailedCodeQL = (d) => {
    ciOnly(d);
    d.checks[0].conclusion = "failure";
  };
  await assert.rejects(
    releaseChecks(fixture(ciOnlyFailedCodeQL)),
    /Native CodeQL/,
  );
});

const one = "1".repeat(40);
const two = "2".repeat(40);
const three = "3".repeat(40);
const headOne = "d".repeat(40);
const headTwo = "e".repeat(40);

test("every pull request merged since production must meet the review rule", async () => {
  // Everything passes: two reviewed PRs and a docs-only push precede the release.
  const passing = (d) => {
    addPull(d, { number: 150, commit: one, prHead: headOne });
    addPush(d, two, [{ filename: "docs/release.md" }]);
    addPull(d, { number: 151, commit: three, prHead: headTwo });
  };
  const api = fixture(passing);
  assert.deepEqual(await releaseChecks(api), {
    sha,
    qualityRunId: 23,
    qualityAttempt: 2,
    pullRequest: 2,
    previous: base,
    pullRequests: [150, 151, 2],
  });
  // Each PR is read once: its files, its head's check runs and its head's statuses.
  for (const number of [150, 151, 2])
    assert.equal(
      api.paths.filter((path) => path.includes(`/pulls/${number}/files?`))
        .length,
      1,
    );
  assert.ok(
    api.paths.some((path) =>
      path.startsWith(`/repos/${repo}/compare/${base}...${sha}?`),
    ),
  );

  // An unreviewed PR in the middle of the release stops it and is named.
  await assert.rejects(
    releaseChecks(
      fixture((d) => {
        addPull(d, {
          number: 150,
          commit: one,
          prHead: headOne,
          reviewed: false,
        });
        addPull(d, { number: 151, commit: three, prHead: headTwo });
      }),
    ),
    {
      message: [
        `The release includes changes that have not met the review rule since previous release commit ${base.slice(0, 12)}:`,
        "- PR #150: The pull request lacks its exact-head independent review evidence.",
      ].join("\n"),
    },
  );

  // A docs-only PR needs no review, but still needs its native CodeQL check.
  const docsOnly = (d) => {
    addPull(d, {
      number: 150,
      commit: one,
      prHead: headOne,
      files: [{ filename: "README.md" }, { filename: "docs/setup.md" }],
      reviewed: false,
    });
  };
  assert.deepEqual(
    (await releaseChecks(fixture(docsOnly))).pullRequests,
    [150, 2],
  );
  await assert.rejects(
    releaseChecks(
      fixture((d) => {
        docsOnly(d);
        d.headChecks[headOne][0].conclusion = "failure";
      }),
    ),
    /- PR #150: Native CodeQL security analysis has not passed/,
  );

  // A push to main that changes reviewed code stops the release; every failure is listed.
  await assert.rejects(
    releaseChecks(
      fixture((d) => {
        addPull(d, {
          number: 150,
          commit: one,
          prHead: headOne,
          reviewed: false,
        });
        addPush(d, two, [{ filename: "apps/jp/src/pages/index.astro" }]);
        addPush(d, three, []);
        d.statuses = [];
      }),
    ),
    {
      message: [
        `The release includes changes that have not met the review rule since previous release commit ${base.slice(0, 12)}:`,
        `- Commit ${two.slice(0, 12)}: The commit reached main without a merged pull request, and its changes need independent review.`,
        `- Commit ${three.slice(0, 12)}: The commit reached main without a merged pull request, and its changes need independent review.`,
        "- PR #150: The pull request lacks its exact-head independent review evidence.",
        "- PR #2: The pull request lacks its exact-head independent review evidence.",
      ].join("\n"),
    },
  );

  // A commit GitHub links to a PR merged elsewhere counts as a push.
  for (const change of [
    (pull) => {
      pull.base.ref = "release";
    },
    (pull) => {
      pull.base.repo.full_name = "fork/repo";
    },
    (pull) => {
      pull.merge_commit_sha = two;
    },
  ])
    await assert.rejects(
      releaseChecks(
        fixture((d) => {
          addPull(d, { number: 150, commit: one, prHead: headOne });
          change(d.commitPulls[one][0]);
          d.commitFiles[one] = appFile;
        }),
      ),
      new RegExp(
        `- Commit ${one.slice(0, 12)}: The commit reached main without a merged pull request`,
      ),
    );
});

test("a release range spanning more than one compare page is read in full", async () => {
  const commits = Array.from({ length: 150 }, (_, i) =>
    (i + 1).toString(16).padStart(40, "f"),
  );
  const api = fixture((d) => {
    for (const commit of commits)
      addPush(d, commit, [{ filename: "docs/x.md" }]);
  });
  assert.deepEqual((await releaseChecks(api)).pullRequests, [2]);
  assert.equal(
    api.paths.filter((path) => path.includes("/compare/")).length,
    2,
  );
  // A range shorter than GitHub's count is incomplete.
  await assert.rejects(
    releaseChecks(
      fixture((d) => {
        d.compare.total_commits = 2;
      }),
    ),
    { message: "GitHub returned an incomplete release range." },
  );
  // The release commit must end the range.
  await assert.rejects(
    releaseChecks(
      fixture((d) => {
        d.compare.commits = [{ sha: one }];
      }),
    ),
    { message: "GitHub returned an incomplete release range." },
  );
});

test("a missing or unrelated previous release commit stops the release before it is checked", async () => {
  for (const options of [{}, { previous: undefined }, { previous: null }]) {
    const api = fixture();
    await assert.rejects(requireReleaseChecks(sha, api, options), {
      message:
        "The previous release commit is unknown, so the commits in this release can't be checked.",
    });
    assert.deepEqual(api.paths, []);
  }
  for (const previous of ["", "main", base.slice(0, 12), email, 7])
    await assert.rejects(releaseChecks(fixture(), previous), {
      message: "The previous release commit must be a full commit SHA.",
    });
  // After a rollback or force-push, production is not an ancestor of the release.
  const notAncestor = {
    message: `Previous release commit ${base.slice(0, 12)} is not an ancestor of release commit ${sha.slice(0, 12)}, so the commits in this release can't be checked.`,
  };
  for (const change of [
    (d) => {
      d.compare = {
        status: "diverged",
        merge_base_commit: { sha: one },
        total_commits: 1,
        commits: [{ sha }],
      };
    },
    (d) => {
      d.compare = {
        status: "behind",
        merge_base_commit: { sha },
        total_commits: 0,
        commits: [],
      };
    },
    (d) => {
      d.compare.merge_base_commit.sha = one;
    },
  ])
    await assert.rejects(releaseChecks(fixture(change)), notAncestor);
  // GitHub cannot compare a commit it no longer has.
  const original = { fetch: globalThis.fetch, token: process.env.GH_TOKEN };
  globalThis.fetch = async () => new Response("{}", { status: 404 });
  process.env.GH_TOKEN = "test-token";
  try {
    const api = fixture();
    const compareThroughGitHub = async (path, label) =>
      path.includes("/compare/") ? githubApi(path, label) : api(path, label);
    await assert.rejects(releaseChecks(compareThroughGitHub), {
      message: `GitHub could not compare previous release commit ${base.slice(0, 12)} with release commit ${sha.slice(0, 12)}, so the commits in this release can't be checked.`,
    });
  } finally {
    globalThis.fetch = original.fetch;
    if (original.token === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = original.token;
  }
  // Releasing the production commit again checks only its own PR.
  const again = fixture();
  assert.deepEqual((await releaseChecks(again, sha)).pullRequests, [2]);
  assert.ok(!again.paths.some((path) => path.includes("/compare/")));
});

function workflowRuns(file, runs, attempts) {
  const api = async (path) => {
    api.paths.push(path);
    if (path.startsWith(`/repos/${repo}/actions/workflows/${file}/runs?`)) {
      assert.match(path, /[?&]branch=main&per_page=100&page=1$/);
      return { workflow_runs: runs };
    }
    const match =
      /\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs\?per_page=100&page=1$/.exec(
        path,
      );
    if (match) return { jobs: attempts[`${match[1]}/${match[2]}`] ?? [] };
    throw new Error(`Unexpected request: ${path}`);
  };
  api.paths = [];
  return api;
}
const releaseRun = (file, id, headSha, { attempt = 1, updated = id } = {}) => ({
  id,
  head_sha: headSha,
  head_branch: "main",
  path: `.github/workflows/${file}`,
  run_attempt: attempt,
  status: "completed",
  conclusion: "success",
  updated_at: new Date(Date.UTC(2026, 10, 30, 0, updated)).toISOString(),
  repository: { full_name: repo },
  head_repository: { full_name: repo },
});
// The release job of one run attempt, with its release step's result and finish time.
const releaseJob = (file, id, attempt, conclusion, minute = id) => [
  {
    name: RELEASE_STEPS[file].job,
    run_id: id,
    run_attempt: attempt,
    steps: [
      { name: "Set up job", conclusion: "success" },
      {
        name: RELEASE_STEPS[file].step,
        conclusion,
        completed_at:
          conclusion === "success"
            ? new Date(Date.UTC(2026, 10, 30, 0, minute)).toISOString()
            : null,
      },
    ],
  },
];

test("a deploy workflow's previous release is its most recent attempt whose release step succeeded", async () => {
  const file = "deploy-fitness-ios.yml";
  const runs = [
    // The newest run never reached the submission.
    releaseRun(file, 30, one),
    // Runs from another branch, workflow or fork never count.
    { ...releaseRun(file, 29, two), head_branch: "topic" },
    { ...releaseRun(file, 28, two), path: ".github/workflows/quality.yml" },
    {
      ...releaseRun(file, 27, two),
      head_repository: { full_name: "fork/repo" },
    },
    releaseRun(file, 26, base),
    releaseRun(file, 25, three),
  ];
  const attempts = {
    "30/1": releaseJob(file, 30, 1, "skipped"),
    "29/1": releaseJob(file, 29, 1, "success"),
    "28/1": releaseJob(file, 28, 1, "success"),
    "27/1": releaseJob(file, 27, 1, "success"),
    "26/1": releaseJob(file, 26, 1, "success"),
    "25/1": releaseJob(file, 25, 1, "success"),
  };
  const api = workflowRuns(file, runs, attempts);
  assert.equal(await previousWorkflowRelease(file, api), base);
  // Run 25 was last active before run 26 released, so it is never read.
  assert.deepEqual(
    api.paths
      .filter((path) => path.includes("/jobs?"))
      .map((path) => /runs\/(\d+\/attempts\/\d+)/.exec(path)[1]),
    ["30/attempts/1", "26/attempts/1"],
  );

  // Attempt 1 released and the rerun, attempt 2, failed: the run still released.
  const rerun = [
    { ...releaseRun(file, 40, one, { attempt: 2 }), conclusion: "failure" },
    releaseRun(file, 26, base),
  ];
  assert.equal(
    await previousWorkflowRelease(
      file,
      workflowRuns(file, rerun, {
        "40/2": releaseJob(file, 40, 2, "failure"),
        "40/1": releaseJob(file, 40, 1, "success"),
        "26/1": releaseJob(file, 26, 1, "success"),
      }),
    ),
    one,
  );
  // A job listed under another attempt or another run is not that attempt's release.
  for (const misplaced of [
    releaseJob(file, 40, 2, "success"),
    releaseJob(file, 39, 1, "success"),
  ])
    assert.equal(
      await previousWorkflowRelease(
        file,
        workflowRuns(file, rerun, {
          "40/2": releaseJob(file, 40, 2, "failure"),
          "40/1": misplaced,
          "26/1": releaseJob(file, 26, 1, "success"),
        }),
      ),
      base,
    );
  // An older run rerun later released after a newer run did.
  assert.equal(
    await previousWorkflowRelease(
      file,
      workflowRuns(
        file,
        [
          releaseRun(file, 50, one),
          releaseRun(file, 45, two, { attempt: 2, updated: 60 }),
        ],
        {
          "50/1": releaseJob(file, 50, 1, "success"),
          "45/2": releaseJob(file, 45, 2, "success", 58),
          "45/1": releaseJob(file, 45, 1, "failure"),
        },
      ),
    ),
    two,
  );

  // With no attempt that released, the release stops.
  const none = {
    message: `No earlier ${file} run released to production, so the commits in this release can't be checked.`,
  };
  await assert.rejects(
    previousWorkflowRelease(
      file,
      workflowRuns(file, runs.slice(0, 4), attempts),
    ),
    none,
  );
  await assert.rejects(
    previousWorkflowRelease(file, workflowRuns(file, [], {})),
    none,
  );
  // A malformed run or release step is never trusted.
  for (const run of [
    releaseRun(file, 26, "main"),
    { ...releaseRun(file, 26, base), run_attempt: 0 },
    { ...releaseRun(file, 26, base), updated_at: "later" },
  ])
    await assert.rejects(
      previousWorkflowRelease(file, workflowRuns(file, [run], attempts)),
      { message: `GitHub returned a malformed ${file} run.` },
    );
  const badStep = releaseJob(file, 26, 1, "success");
  badStep[0].steps[1].completed_at = null;
  await assert.rejects(
    previousWorkflowRelease(
      file,
      workflowRuns(file, [releaseRun(file, 26, base)], { "26/1": badStep }),
    ),
    { message: `GitHub returned a malformed ${file} release step.` },
  );
  // Only the deploy workflows have a release step.
  for (const other of ["quality.yml", "../deploy-jp.yml", "constructor"])
    await assert.rejects(previousWorkflowRelease(other, api), {
      message: "Unsupported release workflow.",
    });
});

test("each deploy workflow names the job and step its previous release is read from", async () => {
  for (const [file, { job, step }] of Object.entries(RELEASE_STEPS)) {
    const source = await readFile(
      new URL(`../.github/workflows/${file}`, import.meta.url),
      "utf8",
    );
    assert.ok(source.includes(`\njobs:\n  ${job}:\n`), file);
    assert.ok(source.includes(`      - name: ${step}\n`), file);
    // Every qualification in the workflow reads its previous release from the workflow itself.
    const calls = source.match(/require-release-checks\.mjs[^\n]*/g);
    assert.ok(calls.length > 0);
    for (const call of calls)
      assert.ok(
        call.includes(`--sha "$RELEASE_SHA" --previous-from ${file}`),
        call,
      );
  }
});

test("a first release checks only the PR merged as the release commit", async () => {
  const api = fixture((d) => {
    // Earlier commits on main are never read for a first release.
    addPull(d, { number: 150, commit: one, prHead: headOne, reviewed: false });
  });
  assert.deepEqual(
    await requireReleaseChecks(sha, api, { firstRelease: true }),
    {
      sha,
      qualityRunId: 23,
      qualityAttempt: 2,
      pullRequest: 2,
      previous: null,
      pullRequests: [2],
    },
  );
  assert.ok(!api.paths.some((path) => path.includes("/compare/")));
  assert.ok(!api.paths.some((path) => path.includes("/pulls/150/")));
  assert.deepEqual(
    (
      await requireReleaseChecks(sha, fixture(), {
        firstRelease: true,
        previous: null,
      })
    ).pullRequests,
    [2],
  );
  // The release PR still needs its review and CodeQL check.
  await assert.rejects(
    requireReleaseChecks(
      sha,
      fixture((d) => {
        d.statuses = [];
      }),
      { firstRelease: true },
    ),
    {
      message: [
        "The first release includes changes that have not met the review rule:",
        "- PR #2: The pull request lacks its exact-head independent review evidence.",
      ].join("\n"),
    },
  );
  // A first release refuses a production commit, and the flag must be a boolean.
  for (const previous of [base, sha]) {
    const refused = fixture();
    await assert.rejects(
      requireReleaseChecks(sha, refused, { firstRelease: true, previous }),
      { message: "A first release must have no production commit." },
    );
    assert.deepEqual(refused.paths, []);
  }
  for (const firstRelease of ["true", 1, null])
    await assert.rejects(
      requireReleaseChecks(sha, fixture(), { firstRelease, previous: base }),
      { message: "The first-release flag must be true or false." },
    );
  // Without the flag, a missing previous commit still stops the release.
  await assert.rejects(
    requireReleaseChecks(sha, fixture(), { firstRelease: false }),
    {
      message:
        "The previous release commit is unknown, so the commits in this release can't be checked.",
    },
  );
});

test("the release commit is classified like the rest of the range", async () => {
  // A push to main that changes only exempt files can be released.
  for (const files of [
    [{ filename: "README.md" }],
    [
      { filename: "docs/setup.md" },
      { filename: ".github/workflows/quality.yml" },
    ],
  ]) {
    const api = fixture((d) => {
      addPull(d, { number: 150, commit: one, prHead: headOne });
      d.pulls = [];
      d.commitFiles[sha] = files;
    });
    const result = await releaseChecks(api);
    assert.equal(result.pullRequest, null);
    assert.deepEqual(result.pullRequests, [150]);
  }
  // A push of reviewed code, an app README among them, needs a PR.
  for (const filename of ["apps/fitness/README.md", "package.json"])
    await assert.rejects(
      releaseChecks(
        fixture((d) => {
          d.pulls = [];
          d.commitFiles[sha] = [{ filename }];
        }),
      ),
      {
        message: [
          `The release includes changes that have not met the review rule since previous release commit ${base.slice(0, 12)}:`,
          `- Commit ${sha.slice(0, 12)}: The commit reached main without a merged pull request, and its changes need independent review.`,
        ].join("\n"),
      },
    );
  // A first release still requires the PR merged as the release commit.
  for (const change of [
    (d) => {
      d.pulls = [];
      d.commitFiles[sha] = [{ filename: "README.md" }];
    },
    (d) => {
      d.pulls.push(d.pulls[0]);
    },
  ])
    await assert.rejects(
      requireReleaseChecks(sha, fixture(change), { firstRelease: true }),
      {
        message:
          "A first release must be a reviewed pull request merged into canonical main.",
      },
    );
});

const forkHead = "f".repeat(40);
// Adds a PR merged from a fork; GitHub may no longer list the fork at all.
function addForkPull(d, options) {
  addPull(d, { ...options, prHead: forkHead });
  d.commitPulls[options.commit][0].head = options.listed
    ? { sha: forkHead, repo: { full_name: "someone/bent-mono" } }
    : { sha: forkHead, repo: null };
}

test("a PR merged from a fork is checked on its head like any other PR", async () => {
  for (const listed of [true, false]) {
    // A reviewed fork PR passes.
    assert.deepEqual(
      (
        await releaseChecks(
          fixture((d) => addForkPull(d, { number: 160, commit: one, listed })),
        )
      ).pullRequests,
      [160, 2],
    );
    // An exempt fork PR needs no review, but still needs CodeQL on its head.
    const exempt = {
      number: 161,
      commit: one,
      listed,
      reviewed: false,
      files: [{ filename: "docs/fork.md" }],
    };
    assert.deepEqual(
      (await releaseChecks(fixture((d) => addForkPull(d, exempt))))
        .pullRequests,
      [161, 2],
    );
    const api = fixture((d) => {
      addForkPull(d, exempt);
      d.headChecks[forkHead][0].conclusion = "failure";
    });
    await assert.rejects(
      releaseChecks(api),
      /- PR #161: Native CodeQL security analysis has not passed/,
    );
    assert.ok(
      api.paths.some((path) =>
        path.includes(`/commits/${forkHead}/check-runs?`),
      ),
    );
    // An unreviewed fork PR that changes reviewed paths stops the release.
    await assert.rejects(
      releaseChecks(
        fixture((d) =>
          addForkPull(d, { number: 162, commit: one, listed, reviewed: false }),
        ),
      ),
      /- PR #162: The pull request lacks its exact-head independent review evidence\./,
    );
  }
});

const unreviewedHead = "9".repeat(40);
const fixHead = "8".repeat(40);
const fixMerge = "7".repeat(40);
// A merged fix PR with its own exact-head review and CodeQL check.
function addFix(d, number, { reviewed = true } = {}) {
  d.fixPulls[number] = {
    number,
    merged_at: "2026-11-27T00:00:00Z",
    merge_commit_sha: fixMerge,
    base: { ref: "main", repo: { full_name: repo } },
    head: { sha: fixHead, repo: { full_name: repo } },
  };
  d.pullFiles[number] = appFile;
  d.headChecks[fixHead] = [{ ...d.checks[0], head_sha: fixHead }];
  d.headStatuses[fixHead] = reviewed
    ? [
        {
          ...d.statuses[0],
          target_url: `https://github.com/${repo}/pull/${number}#issuecomment-5`,
        },
      ]
    : [];
}
// PR #80 merged without review; its after-merge review found two problems.
function afterMerge(d, entry = {}) {
  addPull(d, {
    number: 80,
    commit: one,
    prHead: unreviewedHead,
    reviewed: false,
  });
  d.reviewRecord = {
    reviews: [
      {
        pullRequest: 80,
        head: unreviewedHead,
        review: `https://github.com/${repo}/pull/80#issuecomment-1`,
        findings: [
          {
            summary: "The browser bundle loads the database driver.",
            fixedBy: 85,
          },
          {
            summary: "A replayed save can restore a deleted record.",
            fixedBy: 85,
          },
        ],
        ...entry,
      },
    ],
  };
  addFix(d, 85);
}

test("a PR reviewed after merging passes once every finding has a reviewed fix in the release", async () => {
  const api = fixture((d) => afterMerge(d));
  assert.deepEqual((await releaseChecks(api)).pullRequests, [80, 2]);
  // The record is read at the release commit, and each fix PR is checked once.
  assert.equal(
    api.paths.filter((path) => path.includes("/contents/release-reviews.json"))
      .length,
    1,
  );
  assert.equal(
    api.paths.filter((path) => path.endsWith("/pulls/85")).length,
    1,
  );
  assert.ok(
    api.paths.some((path) => path.includes(`/compare/${fixMerge}...${sha}?`)),
  );

  const refused = async (change, message) =>
    assert.rejects(releaseChecks(fixture(change)), {
      message: [
        `The release includes changes that have not met the review rule since previous release commit ${base.slice(0, 12)}:`,
        `- PR #80: ${message}`,
      ].join("\n"),
    });
  // A finding with no fix yet.
  await refused(
    (d) =>
      afterMerge(d, {
        findings: [
          {
            summary: "Sign-out can leave the account signed in.",
            fixedBy: null,
          },
          {
            summary: "A replayed save can restore a deleted record.",
            fixedBy: 85,
          },
        ],
      }),
    "release-reviews.json lists 1 unresolved after-merge review finding for this pull request.",
  );
  // A record for a different head than the one that merged.
  await refused(
    (d) => afterMerge(d, { head: headOne }),
    `release-reviews.json records head ${headOne.slice(0, 12)} for this pull request, not its merged head ${unreviewedHead.slice(0, 12)}.`,
  );
  // No link to the review on the pull request.
  for (const review of [
    null,
    "https://example.com/review",
    `https://github.com/${repo}/pull/81#issuecomment-1`,
  ])
    await refused(
      (d) => afterMerge(d, { review }),
      "The pull request lacks its exact-head independent review evidence, and release-reviews.json has no link to its after-merge review on the pull request.",
    );
  // A fix PR without its own review.
  await refused((d) => {
    afterMerge(d);
    addFix(d, 85, { reviewed: false });
  }, "Fix PR #85: The pull request lacks its exact-head independent review evidence.");
  // A fix PR that isn't merged into main, or isn't in the release.
  await refused((d) => {
    afterMerge(d);
    d.fixPulls[85].merged_at = null;
  }, "Fix PR #85: The pull request is not merged into canonical main.");
  await refused((d) => {
    afterMerge(d);
    d.fixCompare[fixMerge] = { status: "behind", merge_base_commit: { sha } };
  }, "Fix PR #85: The release commit does not include the pull request.");
  // No entry at all: the usual message.
  await refused((d) => {
    afterMerge(d);
    d.reviewRecord = { reviews: [] };
  }, "The pull request lacks its exact-head independent review evidence.");
  // A malformed record stops the release.
  for (const record of [
    {},
    {
      reviews: [
        { pullRequest: 80, head: unreviewedHead, review: null, findings: [] },
      ],
    },
    {
      reviews: [
        {
          pullRequest: 80,
          head: "main",
          review: null,
          findings: [{ summary: "x", fixedBy: null }],
        },
      ],
    },
    {
      reviews: [
        {
          pullRequest: 80,
          head: unreviewedHead,
          review: null,
          findings: [{ summary: "x", fixedBy: "85" }],
        },
      ],
    },
  ])
    await assert.rejects(
      releaseChecks(
        fixture((d) => {
          afterMerge(d);
          d.reviewRecord = record;
        }),
      ),
      { message: "release-reviews.json at the release commit is malformed." },
    );
  // The record is reviewed code.
  assert.equal(needsReview([{ filename: "release-reviews.json" }]), true);
});

test("the after-merge review record names real merged heads", async () => {
  const record = JSON.parse(
    await readFile(new URL("../release-reviews.json", import.meta.url), "utf8"),
  );
  const numbers = record.reviews.map((entry) => entry.pullRequest);
  assert.deepEqual(numbers, [...new Set(numbers)]);
  for (const entry of record.reviews) {
    assert.match(entry.head, /^[a-f0-9]{40}$/);
    assert.ok(entry.findings.length > 0);
    for (const finding of entry.findings) {
      assert.ok(finding.summary.trim());
      assert.ok(
        finding.fixedBy === null || Number.isSafeInteger(finding.fixedBy),
      );
    }
  }
});
