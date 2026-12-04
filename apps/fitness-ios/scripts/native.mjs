// Native build and test steps for bent Fitness, shared by CI and local runs.
//
//   node scripts/native.mjs xcode <version>     require this Xcode version
//   node scripts/native.mjs prebuild            generate ios/ for APP_VARIANT
//   node scripts/native.mjs build               build the app for the Simulator
//   node scripts/native.mjs seeder              build the seeder and its UI tests
//   node scripts/native.mjs core-test [filter]  run the native core XCTest suites
//   node scripts/native.mjs core-build          build the native cores and their tests
//   node scripts/native.mjs artifact            check the app's entitlements and Info.plist
//   node scripts/native.mjs lint                run SwiftLint
//   node scripts/native.mjs flows [filter]      run the Simulator flows on a new Simulator
//   node scripts/native.mjs replay-swift [scope] compile the first-party Swift again from
//                                               the build logs, for CodeQL: all (the
//                                               default), app, modules or seeder
//
// Build output goes to NATIVE_BUILD_DIR, or ~/Library/Caches/fitness-ios-build,
// never into the repository.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkAppContents,
  checkAppEntitlements,
  checkExtensionContents,
  checkExtensionEntitlements,
  checkExtensionInfoPlist,
  checkInfoPlist,
  checkWatchInfoPlist,
  extensionBinary,
  otoolSectionBytes,
  watchBundle,
} from "./artifact.mjs";

const app = resolve(fileURLToPath(new URL("..", import.meta.url)));
// Build output stays in this user's caches unless NATIVE_BUILD_DIR names another place.
const buildDir = resolve(process.env.NATIVE_BUILD_DIR || join(homedir(), "Library/Caches/fitness-ios-build"));
const derived = join(buildDir, "app");
const seederDerived = join(buildDir, "seeder");
const core = join(app, "modules/fitness-health/ios");
const runProgress = join(app, "modules/workout-activity/ios");
const seeder = join(app, "tools/health-seed");
const variant = process.env.APP_VARIANT || "production";

function run(command, args, options = {}) {
  console.log(`$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { stdio: "inherit", cwd: app, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const output = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: "utf8", cwd: app, maxBuffer: 256 * 1024 * 1024, ...options });

/** Raised once a failed build has been reported, so the command stops. */
class BuildFailure extends Error {}

/**
 * Runs xcodebuild, streaming its output and keeping a copy of its standard
 * output in `log` and of its standard error beside it. When it fails, the
 * errors from both are printed again at the end, where a CI job's log
 * finishes, and the command stops with xcodebuild's status.
 */
async function xcodebuild(args, log, options = {}) {
  console.log(`$ xcodebuild ${args.join(" ")}`);
  const errorLog = `${log}.stderr`;
  const files = { stdout: openSync(log, "w"), stderr: openSync(errorLog, "w") };
  // A reader that goes away, such as `| head`, closes its pipe with EPIPE.
  // The build carries on into its logs and still reports its own status.
  const closed = { stdout: false, stderr: false };
  const onClosed = {
    stdout: () => (closed.stdout = true),
    stderr: () => (closed.stderr = true),
  };
  process.stdout.on("error", onClosed.stdout);
  process.stderr.on("error", onClosed.stderr);
  let status;
  try {
    const child = spawn("xcodebuild", args, { cwd: app, ...options, stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of ["stdout", "stderr"]) {
      const source = child[stream];
      const target = process[stream];
      source.on("data", (chunk) => {
        writeSync(files[stream], chunk);
        if (closed[stream]) return;
        // Waits while the terminal or CI pipe is behind, rather than
        // buffering the whole build in memory.
        if (!target.write(chunk)) {
          source.pause();
          const resume = () => {
            target.off("drain", resume);
            target.off("error", resume);
            source.resume();
          };
          target.on("drain", resume);
          target.on("error", resume);
        }
      });
    }
    status = await new Promise((done, fail) => {
      child.once("error", fail);
      child.once("close", (code) => done(code ?? 1));
    });
  } finally {
    closeSync(files.stdout);
    closeSync(files.stderr);
  }
  // Everything xcodebuild printed reaches the terminal before the summary.
  await Promise.all([flushed(process.stdout), flushed(process.stderr)]);
  if (status === 0) return;
  process.exitCode = status;
  const errors = buildErrors([log, errorLog].map(readIfPossible).join("\n"));
  const summary = errors.length
    ? `\nxcodebuild errors:\n${errors.join("\n")}\n`
    : `\nxcodebuild failed with status ${status}; see ${log} and ${errorLog}.\n`;
  if (!closed.stderr) await new Promise((done) => process.stderr.write(summary, () => done()));
  throw new BuildFailure(`xcodebuild failed with status ${status}.`);
}

/**
 * Resolves once everything written to `stream` so far has been flushed, or
 * at once when the stream has failed.
 */
function flushed(stream) {
  if (stream.destroyed || stream.errored) return Promise.resolve();
  return new Promise((done) => stream.write("", () => done()));
}

/** A file's text, or nothing when it is missing or can't be read. */
function readIfPossible(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/**
 * The compiler and build errors in an xcodebuild log, each with the source
 * line and caret that follow it, without repeats.
 */
export function buildErrors(text) {
  const lines = text.split("\n");
  const errors = [];
  for (const [i, line] of lines.entries()) {
    if (!/(^|: )error: /.test(line)) continue;
    const block = [line];
    for (const next of lines.slice(i + 1, i + 3)) {
      if (!next.trim() || /(^|: )(error|warning|note): /.test(next)) break;
      block.push(next);
    }
    const entry = block.join("\n");
    if (!errors.includes(entry)) errors.push(entry);
  }
  return errors;
}

/**
 * The Swift compile commands a build log shows for the given targets, for
 * the arm64 slice: each target's working directory and its swiftc command,
 * exactly as Xcode ran them.
 */
function swiftCommands(log, targets) {
  const lines = readFileSync(log, "utf8").split("\n");
  const commands = [];
  for (const [i, line] of lines.entries()) {
    const target = /^SwiftDriver (\S+) normal arm64 /.exec(line)?.[1];
    if (!target || !targets.includes(target)) continue;
    const cd = lines[i + 1]?.trim();
    const driver = lines[i + 2]?.trim();
    if (!cd?.startsWith("cd ") || !driver?.startsWith("builtin-SwiftDriver -- "))
      throw new Error(`Unexpected compile entry for ${target} in ${log}.`);
    commands.push({ target, cd: cd.slice(3), command: driver.slice("builtin-SwiftDriver -- ".length) });
  }
  return commands;
}

/** Extra xcodebuild settings, such as CodeQL's, from XCODEBUILD_SETTINGS. */
const extraSettings = (process.env.XCODEBUILD_SETTINGS ?? "").split(/\s+/).filter(Boolean);

/**
 * The builds a replay-swift scope reads, with the targets each must show.
 * The app scope is the app target, the widget extension and the Watch companion; the modules scope
 * is the fitness-health, fitness-charts and workout-activity modules from the
 * same app build, which balances the two jobs' replay times; the seeder scope
 * is the seeder and its UI tests. `project` names the generated app project
 * and is read only for the app target, because the modules and seeder scopes
 * can run without it.
 */
export function replayBuilds(scope, project) {
  const app = [];
  if (scope === "all" || scope === "modules") app.push("FitnessHealth", "FitnessCharts", "WorkoutActivity");
  if (scope === "all" || scope === "app") app.push("WorkoutActivityExtension", "FitnessWatch", project());
  const builds = app.length ? [{ log: "app-build.log", targets: app }] : [];
  if (scope === "all" || scope === "seeder")
    builds.push({ log: "seeder-build.log", targets: ["HealthSeed", "SimulatorFlows"] });
  return builds;
}

/** The replay-swift scope: all, app, modules or seeder, with all as the default. */
export function replayScope(args) {
  if (args.length > 1) throw new Error("Pass at most one replay-swift scope: all, app, modules or seeder.");
  const [scope = "all"] = args;
  if (!["all", "app", "modules", "seeder"].includes(scope))
    throw new Error("Choose a replay-swift scope: all, app, modules or seeder.");
  return scope;
}

/** The generated project's name: bentFitness, or bentFitnessDev for development. */
function project() {
  const workspace = readdirSync(join(app, "ios")).find((name) => name.endsWith(".xcworkspace"));
  if (!workspace) throw new Error("Run prebuild first.");
  return workspace.replace(/\.xcworkspace$/, "");
}

function appPath() {
  return join(derived, `Build/Products/Release-iphonesimulator/${project()}.app`);
}

const commands = {
  xcode([version]) {
    const reported = output("xcodebuild", ["-version"]).split("\n")[0]?.trim();
    if (reported !== `Xcode ${version}`) throw new Error(`Expected Xcode ${version}, found ${reported}.`);
    console.log(output("xcrun", ["swift", "--version"]).trim());
    console.log(`Verified Xcode ${version}.`);
  },

  prebuild() {
    run("npx", ["expo", "prebuild", "--platform", "ios", "--clean"], {
      env: { ...process.env, APP_VARIANT: variant, EXPO_NO_GIT_STATUS: "1", LANG: "en_US.UTF-8" },
    });
  },

  /** Prints the built app's path. */
  "app-path"() {
    console.log(appPath());
  },

  async build() {
    mkdirSync(buildDir, { recursive: true });
    await xcodebuild(
      [
        "-workspace",
        `ios/${project()}.xcworkspace`,
        "-scheme",
        project(),
        "-configuration",
        "Release",
        "-sdk",
        "iphonesimulator",
        "-destination",
        "generic/platform=iOS Simulator",
        "-derivedDataPath",
        derived,
        ...extraSettings,
        "build",
      ],
      join(buildDir, "app-build.log"),
    );
  },

  async seeder() {
    mkdirSync(buildDir, { recursive: true });
    await xcodebuild(
      [
        "-project",
        "HealthSeed.xcodeproj",
        "-scheme",
        "HealthSeed",
        "-configuration",
        "Release",
        "-sdk",
        "iphonesimulator",
        "-destination",
        "generic/platform=iOS Simulator",
        "-derivedDataPath",
        seederDerived,
        ...extraSettings,
        "build-for-testing",
      ],
      join(buildDir, "seeder-build.log"),
      { cwd: seeder },
    );
  },

  /**
   * Runs again, for the arm64 slice, the Swift compile commands of the
   * first-party targets from the last app and seeder builds: the app target
   * with the Swift prebuild generates, the fitness-health, fitness-charts and
   * workout-activity modules, the Live Activity extension, the seeder and its
   * UI tests. CodeQL traces this instead of a whole Xcode build.
   * The app and modules scopes read only the app build, and the seeder scope
   * only the seeder build; see replayBuilds.
   */
  "replay-swift"(args) {
    const builds = replayBuilds(replayScope(args), project);
    const targets = builds.flatMap((build) => swiftCommands(join(buildDir, build.log), build.targets));
    const expected = builds.flatMap((build) => build.targets);
    const missing = expected.filter((target) => !targets.some((entry) => entry.target === target));
    if (missing.length) throw new Error(`No compile commands for ${missing.join(", ")}. Build from clean first.`);
    for (const entry of targets) {
      console.log(`Compiling ${entry.target} again for extraction.`);
      const result = spawnSync("/bin/sh", ["-c", `cd ${entry.cd} && ${entry.command}`], { stdio: "inherit" });
      if (result.status !== 0) process.exit(result.status ?? 1);
    }
  },

  "core-build"() {
    run("swift", ["build", "--build-tests", "--scratch-path", join(buildDir, "core")], { cwd: core });
    run("swift", ["build", "--build-tests", "--scratch-path", join(buildDir, "run-progress")], { cwd: runProgress });
  },

  "core-test"([filter]) {
    const filterArgs = filter ? ["--filter", filter] : [];
    run("swift", ["test", "--scratch-path", join(buildDir, "core"), ...filterArgs], { cwd: core });
    run("swift", ["test", "--scratch-path", join(buildDir, "run-progress"), ...filterArgs], { cwd: runProgress });
  },

  lint() {
    run("swiftlint", ["lint", "--strict", "--config", join(app, ".swiftlint.yml")], { cwd: app });
  },

  artifact() {
    const binary = join(appPath(), project());
    // Simulator builds carry their entitlements in a section of the binary.
    // otool prints the section as bytes for x86_64 and as words for arm64.
    const entitlementsOf = (file) =>
      JSON.parse(
        output("plutil", ["-convert", "json", "-o", "-", "-"], {
          input: Buffer.from(
            otoolSectionBytes(output("xcrun", ["otool", "-X", "-s", "__TEXT", "__entitlements", file])),
          ),
        }),
      );
    const health = checkAppEntitlements(entitlementsOf(binary), variant);
    const plist = JSON.parse(output("plutil", ["-convert", "json", "-o", "-", join(appPath(), "Info.plist")]));
    checkInfoPlist(plist, variant);
    checkAppContents({ files: output("find", [appPath()]).split("\n"), code: output("nm", ["-U", binary]) });
    const extension = join(appPath(), extensionBinary);
    checkExtensionEntitlements(entitlementsOf(extension), variant);
    checkExtensionInfoPlist(
      JSON.parse(
        output("plutil", [
          "-convert",
          "json",
          "-o",
          "-",
          join(appPath(), "PlugIns/WorkoutActivityExtension.appex/Info.plist"),
        ]),
      ),
      variant,
    );
    // The widget types are named in the binary's Swift metadata, not its exported symbols.
    checkExtensionContents(readFileSync(extension).toString("latin1"));
    checkWatchInfoPlist(
      JSON.parse(output("plutil", ["-convert", "json", "-o", "-", join(appPath(), watchBundle, "Info.plist")])),
      plist,
      variant,
    );
    console.log(
      `Artifact: ${plist.CFBundleIdentifier} reads Health data only, with ${health.join(", ")}, and shares ${plist.FitnessAppGroup} with its widget extension.`,
    );
  },

  flows([filter]) {
    const runtime = JSON.parse(output("xcrun", ["simctl", "list", "runtimes", "available", "-j"]))
      .runtimes.filter((r) => r.platform === "iOS")
      .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))[0];
    if (!runtime) throw new Error("No iOS Simulator runtime is installed.");
    const type = runtime.supportedDeviceTypes.filter((t) => t.productFamily === "iPhone").at(-1);
    const udid = output("xcrun", ["simctl", "create", "Fitness flows", type.identifier, runtime.identifier]).trim();
    try {
      run("xcrun", ["simctl", "boot", udid]);
      run("xcrun", ["simctl", "bootstatus", udid, "-b"]);
      if (existsSync(appPath())) run("xcrun", ["simctl", "install", udid, appPath()]);
      const results = join(buildDir, `flows-${Date.now()}.xcresult`);
      run(
        "xcodebuild",
        [
          "-project",
          "HealthSeed.xcodeproj",
          "-scheme",
          "HealthSeed",
          "-configuration",
          "Release",
          "-destination",
          `id=${udid}`,
          "-derivedDataPath",
          seederDerived,
          "-resultBundlePath",
          results,
          ...(filter ? [`-only-testing:SimulatorFlows/${filter}`] : []),
          "test-without-building",
        ],
        { cwd: seeder },
      );
    } finally {
      spawnSync("xcrun", ["simctl", "shutdown", udid], { stdio: "inherit" });
      spawnSync("xcrun", ["simctl", "delete", udid], { stdio: "inherit" });
    }
  },
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [name, ...rest] = process.argv.slice(2);
  const command = commands[name];
  if (!command) {
    console.error(`Choose one of: ${Object.keys(commands).join(", ")}`);
    process.exit(2);
  }
  try {
    await command(rest);
  } catch (error) {
    if (!(error instanceof BuildFailure)) throw error;
  }
}
