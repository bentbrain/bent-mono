/**
 * Builds exercise guide sheets from `guide-sources/<id>.json`.
 *
 *   bun scripts/guides.ts frames <id>                 download the video, cut key frames
 *   bun scripts/guides.ts panels <id> <round> [--only v1-2,...] [--fix-file <path>]
 *                         [--base <round>] [--revise] [--pose v1-2=<png>]
 *                                                    draw a sheet frame by frame
 *   bun scripts/guides.ts compose <id> <round>        lay those frames out as a sheet
 *   bun scripts/guides.ts page <batch> <id>[:<round>]... [--drafts <folder>]
 *                                                    write a batch review page
 *   bun scripts/guides.ts snapshot <id> <round> [--drafts <folder>]
 *                                                    record what a review covers
 *   bun scripts/guides.ts approve <id> <round> [--accepted] [--reviewer <name>]
 *                                                    record the owner's approval
 *   bun scripts/guides.ts install <id>                install the approved round
 *   bun scripts/guides.ts record <id>                 record a guide without a sheet
 *
 * Frames are drawn with OpenAI's image model through `codex exec` and its
 * built-in image tool, signed in with a ChatGPT account. Codex runs in its
 * workspace-write sandbox, limited to the round's folder. Work files go to
 * FITNESS_GUIDE_WORK (default ~/.cache/bent-fitness-guides); video frames
 * stay there and are never committed.
 *
 * Each round is reviewed against the guide text, the variation and the key
 * frames. `snapshot` records the round's sheet, guide and source before
 * review, and the verdict names that snapshot. `approve` accepts only a
 * verdict for the current files, and `install` copies that sheet into the
 * local pictures folder at a path named by its revision, crops the
 * thumbnail, writes their AVIF copies, lists all four in the manifest,
 * updates the guide's revision and records the checksums that
 * tests/guide-sources.test.ts checks. `bun scripts/guide-pictures.ts upload`
 * then copies them to the asset bucket.
 */
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { guides } from "@bent/fitness-contracts/guides";
import type { Guide } from "@bent/fitness-contracts/guides";
import { catalogueEntry } from "@bent/fitness-contracts/catalogue";
import type { CatalogueExercise } from "@bent/fitness-contracts/catalogue";
import {
  guideChecksum,
  illustrationFiles,
  illustrationRevision,
  installLock,
  panelPrompt,
  picturesDirectory,
  readIfPresent,
  readSource,
  sha256,
  slug,
  sourceChecksum,
  snapshotChecksum,
  sourcesDirectory,
  workDirectory,
} from "./guide-source";
import type { GuideSource } from "./guide-source";
import { manifestFile, readManifest } from "./guide-assets";
import {
  encodedProblem,
  encodeSheet,
  encodeThumbnail,
  manifestText,
} from "./guide-pictures";

const work = workDirectory;
const [command, id, ...rest] = process.argv.slice(2);
const roundPattern = /^\d{1,3}$/;
const framePattern = /^v[12]-[123]$/;

function run(program: string, args: string[], options: { cwd?: string } = {}) {
  const result = spawnSync(program, args, {
    stdio: ["ignore", "inherit", "inherit"],
    ...options,
  });
  if (result.status !== 0)
    throw new Error(`${program} ${args[0] ?? ""} exited with ${result.status}`);
}
function folder(...parts: string[]) {
  const path = join(work, ...parts);
  mkdirSync(path, { recursive: true });
  return path;
}
/** A flag's value; a flag with no value after it is an error. */
function option(name: string) {
  const index = rest.indexOf(name);
  if (index === -1) return undefined;
  const value = rest[index + 1];
  if (value === undefined || value.startsWith("--"))
    throw new Error(`${name} needs a value.`);
  return value;
}
function checked(value: string | undefined, pattern: RegExp, what: string) {
  if (value === undefined || !pattern.test(value))
    throw new Error(`${value ?? "(none)"} is not a valid ${what}.`);
  return value;
}
const escape = (value: string) =>
  value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * JSON as the repository's Prettier writes it: two-space indents, and short
 * arrays of plain values on one line when they fit in 80 columns.
 */
function json(value: unknown) {
  const format = (item: unknown, indent: string, lead: number): string => {
    const inner = `${indent}  `;
    if (Array.isArray(item)) {
      if (item.length === 0) return "[]";
      if (item.every((part) => part === null || typeof part !== "object")) {
        const line = `[${item.map((part) => JSON.stringify(part)).join(", ")}]`;
        if (lead + line.length + 1 <= 80) return line;
      }
      const parts = item.map(
        (part) => inner + format(part, inner, inner.length),
      );
      return `[\n${parts.join(",\n")}\n${indent}]`;
    }
    if (item !== null && typeof item === "object") {
      const entries = Object.entries(item).filter(
        ([, part]) => part !== undefined,
      );
      if (entries.length === 0) return "{}";
      const parts = entries.map(([key, part]) => {
        const label = `${inner}${JSON.stringify(key)}: `;
        return label + format(part, inner, label.length);
      });
      return `{\n${parts.join(",\n")}\n${indent}}`;
    }
    return JSON.stringify(item);
  };
  return `${format(value, "", 0)}\n`;
}

/** The downloaded video and key-frame grid for a source's exact video and window. */
function videoFiles(source: GuideSource) {
  const [start, end] = source.video.demo;
  const directory = join(work, source.id, "video");
  return {
    directory,
    video: join(directory, `${source.video.id}.mp4`),
    demo: join(directory, `demo-${source.video.id}-${start}-${end}.png`),
  };
}

function frames(id: string) {
  const source = readSource(id);
  const files = videoFiles(source);
  mkdirSync(files.directory, { recursive: true });
  if (!existsSync(files.video)) {
    const url = new URL("https://www.youtube.com/watch");
    url.searchParams.set("v", source.video.id);
    run(
      "yt-dlp",
      [
        "-q",
        "-f",
        "bv*[height<=480][ext=mp4]/b[height<=480]",
        "-o",
        `${source.video.id}.%(ext)s`,
        "--write-info-json",
        "--write-auto-subs",
        "--sub-langs",
        "en",
        "--convert-subs",
        "srt",
        "--",
        url.href,
      ],
      { cwd: files.directory },
    );
  }
  const [start, end] = source.video.demo;
  const step = Math.max(1, (end - start) / 16).toFixed(2);
  run("ffmpeg", [
    "-loglevel",
    "error",
    "-y",
    "-ss",
    String(start),
    "-t",
    String(end - start),
    "-i",
    files.video,
    "-vf",
    `fps=1/${step},scale=480:-1,tile=4x4`,
    "-frames:v",
    "1",
    files.demo,
  ]);
  console.log(files.demo);
}

/**
 * Runs OpenAI's image model once through `codex exec`, sandboxed to the
 * output's folder, and returns once the PNG is at `output`.
 */
function image(
  prompt: string,
  output: string,
  {
    edit,
    like,
    pose,
  }: {
    /** The frame to edit. */
    edit?: string;
    /** A frame showing the same person and equipment from another camera. */
    like?: string;
    /** A video still whose body and joint angles the frame copies. */
    pose?: string;
  } = {},
) {
  const attached = [
    edit && [edit, "the edit target"],
    like && [
      like,
      "a reference for the person, clothing and equipment only; match them, but draw from the camera the prompt describes",
    ],
    pose && [
      pose,
      "a video frame used only as a pose reference: copy the body and joint angles it shows (torso angle, hip, knee, elbow and arm positions), never the photo's look, background, logos or text",
    ],
  ].filter((item): item is [string, string] => !!item);
  for (const [path] of attached)
    if (!existsSync(path)) throw new Error(`${path} doesn't exist.`);
  const references = attached.map(([path]) => path);
  // A new image is drawn to its own file and replaces `output` only once it
  // exists, so an earlier image is never kept in its place.
  const temporary = `${output}.${process.pid}-${Date.now()}.png`;
  const instruction = [
    "Use your built-in image generation tool exactly once.",
    edit
      ? "Edit the first attached image with the prompt below."
      : "Generate a new image with the prompt below.",
    ...attached.map(
      ([, role], index) => `Attached image ${index + 1} is ${role}.`,
    ),
    "Pass the prompt verbatim. Do not add to it, shorten it or describe the result. Do nothing else.",
    `When the image is saved, copy that PNG file to ${temporary} and reply with that path only.`,
    "",
    "PROMPT:",
    prompt,
  ].join("\n");
  // The image service occasionally refuses a harmless exercise frame; one
  // retry usually succeeds.
  for (let attempt = 1; attempt <= 2 && !existsSync(temporary); attempt++)
    run("codex", [
      "exec",
      "--skip-git-repo-check",
      "--sandbox",
      "workspace-write",
      "-C",
      join(output, ".."),
      ...references.flatMap((reference) => ["-i", reference]),
      "--",
      instruction,
    ]);
  if (!existsSync(temporary))
    throw new Error(`No image was saved for ${output}.`);
  renameSync(temporary, output);
}

/**
 * Draws a sheet one frame at a time, so the parts that stay still in the
 * exercise stay still on the sheet. Each view's first frame is drawn, and
 * its other two frames are edits of it that move only what the exercise
 * moves. The second view's first frame uses the first view's as a
 * reference for the person and equipment. `--only v1-2,v2-3` redraws just
 * those frames (with `--fix-file` notes) and copies the rest from the
 * previous round or `--base`. `compose` then lays the frames out as a sheet.
 */
function panels(id: string, round: string) {
  const source = readSource(id);
  const directory = folder(id, `round-${round}`);
  const base = checked(
    option("--base") ?? String(Number(round) - 1),
    roundPattern,
    "round",
  );
  const previous = join(work, id, `round-${base}`);
  const only = option("--only")
    ?.split(",")
    .map((name) => checked(name, framePattern, "frame"));
  const fixFile = option("--fix-file");
  const fix = fixFile ? readFileSync(fixFile, "utf8") : "";
  // A note line starting with [v1-1,v2-3] applies only to those frames.
  const notesFor = (name: string) => {
    const lines = fix
      .split("\n")
      .filter((line) => line.trim())
      .flatMap((line) => {
        const scoped = /^\[([^\]]*)\](.*)$/.exec(line.trim());
        if (!scoped) return [line];
        const frames = scoped[1]!.split(",").map((frame) => frame.trim());
        return frames.includes(name) ? [scoped[2]!.trim()] : [];
      });
    return lines.length
      ? `\n\nCorrect these problems from the previous attempt:\n${lines.join("\n")}`
      : "";
  };
  // --pose v1-2=<frame.png> attaches a video frame as a pose reference.
  const poses = new Map(
    rest.flatMap((value, index) => {
      if (value === "--pose" && rest[index + 1] === undefined)
        throw new Error("--pose needs a frame and a path.");
      if (rest[index - 1] !== "--pose") return [];
      const split = value.indexOf("=");
      const name = split === -1 ? value : value.slice(0, split);
      const path = split === -1 ? "" : value.slice(split + 1);
      if (!path) throw new Error(`--pose ${value} needs a frame and a path.`);
      return [[checked(name, framePattern, "frame"), path] as const];
    }),
  );
  const jobs: (() => void)[][] = [[], []];
  for (const view of [1, 2] as const)
    for (const phase of [1, 2, 3] as const) {
      const name = `v${view}-${phase}`;
      const output = join(directory, `${name}.png`);
      const earlier = join(previous, `${name}.png`);
      if (only && !only.includes(name)) {
        copyFileSync(earlier, output);
        continue;
      }
      const notes = notesFor(name);
      const first = join(directory, `v${view}-1.png`);
      const firstOfView1 = join(directory, "v1-1.png");
      // A first frame with notes, or any frame with --revise, corrects its
      // earlier version and keeps what was right.
      const correct =
        (phase === 1 || rest.includes("--revise")) &&
        notes &&
        existsSync(earlier);
      jobs[phase === 1 && view === 1 ? 0 : 1]!.push(() => {
        const prompt = correct
          ? `Edit the attached exercise illustration frame. Correct only the problems below and keep everything else exactly as it is.${notes}\n\nThe corrected frame must still match this specification:\n\n${phase === 1 ? panelPrompt(source, view === 1 ? 0 : 1, 0, false) : `the same frame, showing: ${source.variation.phases[phase - 1]!.pose}`}`
          : phase === 1
            ? panelPrompt(source, view === 1 ? 0 : 1, 0) + notes
            : `Edit the attached exercise illustration frame to show the next phase of the movement.\n\nKeep EXACTLY as they are: the camera, framing and scale, the white background, the person's face, build and clothing, the equipment and its position, and these parts of the body, which do not move in this exercise: ${source.variation.fixed ?? "everything the movement doesn't move"}.\n\nChange only the moving parts so the frame shows: ${source.variation.phases[phase - 1]!.pose}\n\nAdd one small cobalt-blue arrow beside the moving part, pointing along its real path in this camera view. No text, letters or numbers.${notes}`;
        image(
          prompt,
          output,
          correct
            ? { edit: earlier, pose: poses.get(name) }
            : phase === 1
              ? {
                  like: view === 2 ? firstOfView1 : undefined,
                  pose: poses.get(name),
                }
              : { edit: first, pose: poses.get(name) },
        );
        writeFileSync(output.replace(/\.png$/, ".prompt.txt"), prompt);
      });
    }
  // The first view's first frame comes first; the second view's first frame
  // references it, and the later frames edit their view's first frame.
  for (const job of [...jobs[0]!, ...jobs[1]!]) job();
  console.log(directory);
}

const chrome =
  process.env.CHROME ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

/**
 * Lays out a frame-by-frame round as a 1024×1536 sheet in the house style:
 * header, two view labels, three rows with phase labels, and the footer
 * cues. Text is set as type, never drawn by the image model. The phase-2
 * row starts at y=590, where `install` crops the thumbnail.
 */
function compose(id: string, round: string) {
  const { variation } = readSource(id);
  const directory = join(work, id, `round-${round}`);
  const missing = ["v1-1", "v1-2", "v1-3", "v2-1", "v2-2", "v2-3"].filter(
    (name) => !readIfPresent(join(directory, `${name}.png`)),
  );
  if (missing.length)
    throw new Error(`Round ${round} of ${id} has no ${missing.join(", ")}.`);
  const frame = (view: number, phase: number) =>
    `<div class="frame"><img src="v${view}-${phase}.png" alt="">${view === 1 ? `<span class="pill row">${escape(variation.phases[phase - 1]!.label)}</span>` : ""}</div>`;
  const html = `<!doctype html><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0}
html,body{width:1024px;height:1536px;background:#fff;overflow:hidden}
body{font-family:"Helvetica Neue",Helvetica,Arial,sans-serif;color:#0b0b0b}
h1{position:absolute;top:6px;left:0;right:0;text-align:center;font-size:54px;font-weight:800;letter-spacing:-.01em;line-height:70px}
.pill{background:#e4e4e4;border-radius:12px;font-weight:700;letter-spacing:.01em;display:inline-block}
.views{position:absolute;top:86px;left:0;right:0;display:grid;grid-template-columns:1fr 1fr;justify-items:center}
.views .pill{font-size:28px;padding:5px 26px}
.grid{position:absolute;top:142px;left:6px;right:6px;display:grid;grid-template-columns:1fr 1fr;grid-template-rows:repeat(3,448px)}
.frame{position:relative;border:1.5px solid #d8d8d8;margin:0 3px 0 3px;border-bottom:none;overflow:hidden;display:flex;align-items:center;justify-content:center;padding:46px 6px 4px}
.frame img{max-width:100%;max-height:100%;object-fit:contain}
.row{position:absolute;top:10px;left:10px;font-size:28px;padding:4px 16px}
footer{position:absolute;left:10px;right:10px;top:1490px;height:40px;border-radius:12px;background:#e4e4e4;font-size:27px;font-weight:700;display:flex;align-items:center;justify-content:center}
</style>
<h1>${escape(variation.title)}</h1>
<div class="views"><span class="pill">${escape(variation.views[0])}</span><span class="pill">${escape(variation.views[1])}</span></div>
<div class="grid">${[1, 2, 3].map((phase) => frame(1, phase) + frame(2, phase)).join("")}</div>
<footer>${variation.footer.map(escape).join(" · ")}</footer>`;
  const page = join(directory, "sheet.html");
  writeFileSync(page, html);
  const output = join(work, id, `round-${round}.png`);
  run(chrome, [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    "--window-size=1024,1536",
    `--screenshot=${output}`,
    `file://${page}`,
  ]);
  console.log(output);
}

function thumbnail(sheet: string, thumb: string, top = 590, height = 412) {
  run("ffmpeg", [
    "-loglevel",
    "error",
    "-y",
    "-i",
    sheet,
    "-vf",
    `crop=1024:${height}:0:${top},scale=512:-2,pad=512:206:0:(206-ih)/2:white`,
    "-q:v",
    "4",
    thumb,
  ]);
}

/**
 * The reviewer's verdict on one round. Only the header counts: the first
 * line names the snapshot reviewed and the second gives the verdict, so
 * quoted text further down can't change either.
 */
function verdictFor(id: string, round: number | string) {
  const path = join(work, id, `verdict-${round}.md`);
  const text = readIfPresent(path)?.toString("utf8").trim() ?? "";
  const [first = "", second = ""] = text.split("\n").map((line) => line.trim());
  const snapshot = /^SNAPSHOT: ([0-9a-f]{64})$/.exec(first)?.[1];
  const verdict = /^VERDICT: (PASS|FAIL)$/.exec(second)?.[1];
  return {
    text,
    snapshot,
    verdict,
    passed: snapshot !== undefined && verdict === "PASS",
  };
}

/**
 * The guide a review covers: the catalogue guide, or a `{ guide }` draft
 * from `--drafts` for an exercise not in the catalogue yet.
 */
function guideFor(id: string) {
  const guide = guides.find((item) => item.id === id);
  if (guide) return guide;
  const drafts = option("--drafts");
  const draft = drafts ? readIfPresent(join(drafts, `${id}.json`)) : undefined;
  if (draft) {
    const value = (JSON.parse(draft.toString("utf8")) as { guide?: Guide })
      .guide;
    if (value?.id === id) return value;
  }
  throw new Error(`${id} has no guide in guides.ts or --drafts.`);
}

type Snapshot = {
  sheet: string;
  guide: string;
  source: string;
  video: string;
  snapshot: string;
};

/** A sheet, guide and source hashed together. */
function snapshotOf(
  sheet: Buffer,
  guide: Guide,
  source: GuideSource,
): Snapshot {
  if (guide.video !== source.video.id)
    throw new Error(
      `The ${guide.id} guide links video ${guide.video} but its source follows ${source.video.id}.`,
    );
  const parts = {
    sheet: sha256(sheet),
    guide: guideChecksum(guide),
    source: sourceChecksum(source),
    video: source.video.id,
  };
  return { ...parts, snapshot: snapshotChecksum(parts) };
}

/** The snapshot of a round's current files. */
function roundSnapshot(id: string, round: number | string) {
  const sheet = join(work, id, `round-${round}.png`);
  const bytes = readIfPresent(sheet);
  if (!bytes) throw new Error(`${sheet} doesn't exist.`);
  return snapshotOf(bytes, guideFor(id), readSource(id));
}

/**
 * Records what a review of one round covers. The reviewer's verdict starts
 * with `SNAPSHOT: <hash>`, so a verdict only ever approves these exact files.
 */
function snapshot(id: string, round: string) {
  const record = roundSnapshot(id, round);
  writeFileSync(join(work, id, `review-${round}.json`), json(record));
  console.log(record.snapshot);
}

type Approval = Snapshot & {
  id: string;
  round: string;
  result: "passed" | "accepted";
  rounds: number;
  reviewer: string;
  reviewed: string;
  approved: string;
};

/**
 * Records the owner's approval of one reviewed round. The round's verdict
 * must name the snapshot of its current files in its header, and must pass
 * unless `--accepted` records a round the owner accepted after the review
 * limit.
 */
function approve(id: string, round: string) {
  const current = roundSnapshot(id, round);
  const verdict = verdictFor(id, round);
  if (verdict.snapshot !== current.snapshot || verdict.verdict === undefined)
    throw new Error(
      `The review of round ${round} of ${id} doesn't start with SNAPSHOT: ${current.snapshot} and a VERDICT line.`,
    );
  const accepted = rest.includes("--accepted");
  if (!accepted && !verdict.passed)
    throw new Error(
      `Round ${round} of ${id} didn't pass review; approve a passing round or add --accepted.`,
    );
  const today = new Date().toISOString().slice(0, 10);
  const approval: Approval = {
    id,
    round,
    ...current,
    result: accepted ? "accepted" : "passed",
    rounds: readdirSync(join(work, id)).filter((name) =>
      /^verdict-\d+\.md$/.test(name),
    ).length,
    reviewer: option("--reviewer") ?? "gpt-6.2-sol",
    reviewed: today,
    approved: today,
  };
  writeFileSync(join(work, id, "approval.json"), json(approval));
  console.log(`Approved round ${round} of ${id}.`);
}

const contractGuides = new URL(
  "../../../packages/fitness-contracts/src/guides.ts",
  import.meta.url,
);

/**
 * Installs the approved round. The sheet and source are each read once;
 * that copy must match the approval, and every output (sheet, thumbnail,
 * their AVIF copies, manifest, source record and revision) is prepared
 * before anything is written. The writes run under a lock, and a failed
 * write restores the earlier files. Pictures go to the local pictures
 * folder at paths named by their revision; earlier files stay listed for
 * app builds that use them.
 */
async function installFrom(id: string, staging: string) {
  const approvalPath = join(work, id, "approval.json");
  const saved = readIfPresent(approvalPath);
  if (!saved) throw new Error(`Run approve for ${id} before installing it.`);
  const approval = JSON.parse(saved.toString("utf8")) as Approval;
  const round = checked(approval.round, roundPattern, "round");
  if (approval.id !== id)
    throw new Error(`${approvalPath} is for ${approval.id}.`);
  const guide = guides.find((item) => item.id === id);
  if (!guide) throw new Error(`Add the ${id} guide to guides.ts first.`);
  const sheet = join(staging, `${id}.png`);
  copyFileSync(join(work, id, `round-${round}.png`), sheet);
  const bytes = readFileSync(sheet);
  const source = readSource(id);
  if (snapshotOf(bytes, guide, source).snapshot !== approval.snapshot)
    throw new Error(
      `The sheet, guide or source changed since round ${round} of ${id} was approved.`,
    );
  const thumb = join(staging, `${id}.jpg`);
  thumbnail(sheet, thumb, source.thumbTop, source.thumbHeight);
  const thumbBytes = readFileSync(thumb);
  const encodedSheet = await encodeSheet(bytes);
  const encodedThumb = await encodeThumbnail(
    bytes,
    source.thumbTop,
    source.thumbHeight,
  );
  for (const [name, problem] of [
    ["sheet", await encodedProblem(bytes, encodedSheet, "sheet")],
    ["thumbnail", await encodedProblem(thumbBytes, encodedThumb, "thumbnail")],
  ])
    if (problem) throw new Error(`The AVIF ${name} of ${id} ${problem}.`);
  const illustration = sha256(bytes);
  const revision = illustrationRevision(illustration, sha256(thumbBytes));
  const record: GuideSource = {
    ...source,
    checksums: {
      guide: approval.guide,
      source: approval.source,
      illustration,
      thumbnail: sha256(thumbBytes),
    },
    review: {
      reviewer: approval.reviewer,
      rounds: approval.rounds,
      result: approval.result,
      reviewed: approval.reviewed,
      approved: approval.approved,
    },
  };
  const files = illustrationFiles(id, revision);
  // One lock beside the contracts file, so every install into this
  // checkout waits for the others whatever its work or temporary folder.
  const lock = installLock;
  try {
    mkdirSync(lock);
  } catch {
    throw new Error(`Another install is running; remove ${lock} if it isn't.`);
  }
  // Every output is written next to its destination first, then published
  // by rename. A failure moves each backup back into place; a backup that
  // can't be restored is kept and named in the error.
  const stamp = `${process.pid}-${Date.now()}`;
  const staged: { path: string; temporary: string; backup?: string }[] = [];
  const published: typeof staged = [];
  const kept: string[] = [];
  let failed = false;
  try {
    const contracts = readFileSync(contractGuides, "utf8");
    const entry = new RegExp(`(\n    id: "${id}",\n    revision: ")[^"]*(")`);
    if (!entry.test(contracts))
      throw new Error(`Give the ${id} guide a revision field in guides.ts.`);
    const manifest = readManifest();
    const pictures = (folder: string) => new URL(folder, picturesDirectory);
    mkdirSync(pictures("thumbs/"), { recursive: true });
    // Listed files never change. Installing a round again keeps the AVIF
    // copies its revision already lists, even if the encoder now differs.
    const listedCopy = (path: string, fresh: Buffer) => {
      const listed = manifest.encoded[path];
      if (!listed || sha256(fresh) === listed) return fresh;
      const present = readIfPresent(pictures(path));
      if (present && sha256(present) === listed) return present;
      throw new Error(
        `The manifest lists ${path} with other bytes. Run \`bun scripts/guide-pictures.ts restore\`, then install again.`,
      );
    };
    const sheetCopy = listedCopy(files.encodedSheet, encodedSheet);
    const thumbCopy = listedCopy(files.encodedThumbnail, encodedThumb);
    const outputs: [URL, string | Buffer][] = [
      [pictures(files.sheet), bytes],
      [pictures(files.thumbnail), thumbBytes],
      [pictures(files.encodedSheet), sheetCopy],
      [pictures(files.encodedThumbnail), thumbCopy],
      [new URL(`${id}.json`, sourcesDirectory), json(record)],
      [contractGuides, contracts.replace(entry, `$1${revision}$2`)],
      [
        manifestFile,
        manifestText({
          pictures: {
            ...manifest.pictures,
            [files.sheet]: illustration,
            [files.thumbnail]: sha256(thumbBytes),
          },
          encoded: {
            ...manifest.encoded,
            [files.encodedSheet]: sha256(sheetCopy),
            [files.encodedThumbnail]: sha256(thumbCopy),
          },
        }),
      ],
    ];
    for (const [url, contents] of outputs) {
      const path = fileURLToPath(url);
      const step: (typeof staged)[number] = {
        path,
        temporary: `${path}.${stamp}.new`,
      };
      staged.push(step);
      writeFileSync(step.temporary, contents);
      const backup = `${path}.${stamp}.old`;
      try {
        copyFileSync(path, backup);
        step.backup = backup;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    for (const step of staged) {
      renameSync(step.temporary, step.path);
      published.push(step);
    }
  } catch (error) {
    failed = true;
    const unrestored: string[] = [];
    for (const step of [...published].reverse())
      try {
        if (step.backup) renameSync(step.backup, step.path);
        else rmSync(step.path, { force: true });
      } catch (undo) {
        unrestored.push(`${step.path}: ${String(undo)}`);
        if (step.backup) kept.push(step.backup);
      }
    if (unrestored.length)
      throw new Error(
        `${String(error)}\nThese files couldn't be restored; their earlier versions are kept beside them:\n${unrestored.join("\n")}`,
      );
    throw error;
  } finally {
    for (const step of staged)
      for (const leftover of [step.temporary, step.backup])
        if (leftover && !kept.includes(leftover))
          try {
            rmSync(leftover, { force: true });
          } catch {
            if (failed) kept.push(leftover);
          }
    try {
      rmSync(lock, { recursive: true, force: true });
    } catch {
      console.error(`Remove ${lock} before the next install.`);
    }
  }
  console.log(
    `Installed round ${round} of ${id} as ${revision}. Upload it with \`bun scripts/guide-pictures.ts upload\` before releasing.`,
  );
}

/**
 * Records the source of a catalogue guide that has no illustration yet, with
 * checksums of its guide text and source and none for a sheet. The guide
 * shows its written steps and tutorial video until `install` adds a sheet.
 */
function record(id: string) {
  const guide = guides.find((item) => item.id === id);
  if (!guide || !catalogueEntry(id))
    throw new Error(`Add ${id} to catalogue.ts and guides.ts first.`);
  // The install lock keeps an install from adding a sheet between the
  // check below and the write.
  const lock = installLock;
  try {
    mkdirSync(lock);
  } catch {
    throw new Error(`Another install is running; remove ${lock} if it isn't.`);
  }
  try {
    const contracts = readFileSync(contractGuides, "utf8");
    const entry = new RegExp(`\n    id: "${id}",\n    revision: "",`);
    if (guide.revision || !entry.test(contracts))
      throw new Error(
        `${id} has an illustration; install a reviewed round to change it.`,
      );
    writeRecord(id, guide);
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
function writeRecord(id: string, guide: Guide) {
  const source = readSource(id);
  if (guide.video !== source.video.id)
    throw new Error(
      `The ${id} guide links video ${guide.video} but its source follows ${source.video.id}.`,
    );
  const entry: GuideSource = {
    id: source.id,
    video: source.video,
    variation: source.variation,
    thumbTop: source.thumbTop,
    thumbHeight: source.thumbHeight,
    checksums: {
      guide: guideChecksum(guide),
      source: sourceChecksum(source),
      illustration: "",
      thumbnail: "",
    },
  };
  writeFileSync(new URL(`${id}.json`, sourcesDirectory), json(entry));
  console.log(`Recorded ${id} without an illustration.`);
}

/** Installs through a scratch folder that is removed whatever happens. */
async function install(id: string) {
  const staging = mkdtempSync(join(tmpdir(), "guide-"));
  try {
    await installFrom(id, staging);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/**
 * A review page with each candidate sheet beside its video, key frames,
 * guide and the review of the round shown. Name an exercise as `<id>` for
 * its latest round or `<id>:<round>` for another. `--drafts <folder>` reads
 * `{ guide, catalogue }` drafts for exercises not in the catalogue yet.
 * Images are copied next to the page so the folder can be shared as it is.
 */
function page(batch: string, items: string[]) {
  const drafts = option("--drafts");
  // Each card reads its sheet, guide and source once and renders from those
  // same inputs, so a pass is shown only beside the files it covers.
  const reviewed = items
    .filter(
      (item, index) => items[index - 1] !== "--drafts" && item !== "--drafts",
    )
    .map((item) => {
      const [name = item, chosen] = item.split(":");
      const id = checked(name, slug, "exercise id");
      let files: string[] = [];
      try {
        files = readdirSync(join(work, id));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      const rounds = files
        .map((file) => /^round-(\d+)\.png$/.exec(file)?.[1])
        .filter((round): round is string => round !== undefined)
        .sort((a, b) => Number(a) - Number(b));
      // Rounds keep the spelling of their file names; numbers only sort them.
      const round =
        chosen === undefined
          ? rounds.at(-1)
          : checked(chosen, roundPattern, "round");
      const source = readSource(id);
      const draftFile = drafts
        ? readIfPresent(join(drafts, `${id}.json`))
        : undefined;
      const draft = draftFile
        ? (JSON.parse(draftFile.toString("utf8")) as {
            guide?: Guide;
            catalogue?: CatalogueExercise;
          })
        : undefined;
      const guide = guides.find((entry) => entry.id === id) ?? draft?.guide;
      const entry = catalogueEntry(id) ?? draft?.catalogue;
      // The sheet installed for the current revision, or the plain file
      // before a guide has one, from the local pictures folder.
      const liveSource = fileURLToPath(
        new URL(
          guide?.revision
            ? illustrationFiles(id, guide.revision).sheet
            : `${id}.png`,
          picturesDirectory,
        ),
      );
      const sheetPath =
        round === undefined ? liveSource : join(work, id, `round-${round}.png`);
      const sheet = readIfPresent(sheetPath);
      const review =
        round === undefined
          ? { text: "", snapshot: undefined, passed: false }
          : verdictFor(id, round);
      const matches =
        sheet !== undefined &&
        guide !== undefined &&
        review.snapshot !== undefined &&
        review.snapshot === snapshotOf(sheet, guide, source).snapshot;
      const key = round === undefined ? `${id}-live` : `${id}-round-${round}`;
      return {
        id,
        key,
        round,
        reviews: files.filter((file) => /^verdict-\d+\.md$/.test(file)).length,
        verdict: {
          text: review.text,
          passed: review.passed && matches,
          matches,
        },
        source,
        guide,
        entry,
        sheet,
        liveSource,
      };
    });
  const keys = reviewed.map((item) => item.key);
  const repeated = keys.find((key, index) => keys.indexOf(key) !== index);
  if (repeated) throw new Error(`${repeated} is listed more than once.`);
  // Each run writes a new folder of its own, and its page last, so an
  // earlier page never points at images from a later run.
  const directory = mkdtempSync(
    join(folder("batches", batch), `${new Date().toISOString().slice(0, 10)}-`),
  );
  const cards = reviewed.map(
    ({
      id,
      key,
      round,
      reviews,
      verdict,
      source,
      guide,
      entry,
      sheet,
      liveSource,
    }) => {
      if (!sheet)
        throw new Error(`${id} has no sheet for round ${round ?? "live"}.`);
      const image = `${key}-sheet.jpg`;
      const shown = join(directory, `${key}-sheet.png`);
      writeFileSync(shown, sheet);
      run("ffmpeg", [
        "-loglevel",
        "error",
        "-y",
        "-i",
        shown,
        "-q:v",
        "3",
        join(directory, image),
      ]);
      rmSync(shown);
      const live = existsSync(liveSource) ? `${id}-installed.jpg` : undefined;
      if (live)
        run("ffmpeg", [
          "-loglevel",
          "error",
          "-y",
          "-i",
          liveSource,
          "-vf",
          "scale=360:-1",
          "-q:v",
          "5",
          join(directory, live),
        ]);
      // Key frames only from this source's exact video and demonstration window.
      const demoSource = videoFiles(source).demo;
      const demo = existsSync(demoSource) ? `${key}-frames.jpg` : undefined;
      if (demo)
        run("ffmpeg", [
          "-loglevel",
          "error",
          "-y",
          "-i",
          demoSource,
          "-vf",
          "scale=960:-1",
          "-q:v",
          "5",
          join(directory, demo),
        ]);
      const [start, end] = source.video.demo;
      const clock = (seconds: number) =>
        `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
      const link = new URL("https://www.youtube.com/watch");
      link.searchParams.set("v", source.video.id);
      link.searchParams.set("t", `${start}s`);
      const status = verdict.passed
        ? `Passed review in round ${round}`
        : `Flagged after ${reviews} reviews · showing round ${round ?? "live"}`;
      const meta = entry
        ? `${entry.equipment.map((item) => item.replace(/-/g, " ")).join(", ") || "floor"} · ${entry.load} load · ${entry.pattern.replace(/-/g, " ")} · ${entry.level}`
        : "";
      return `<article id="${escape(key)}" class="card${verdict.passed ? "" : " flagged"}">
  <header><h2>${escape(source.variation.title)}</h2><span class="status">${escape(status)}</span></header>
  <p class="meta">${escape(meta)}</p>
  <div class="pair">
    <a class="sheet" href="${escape(image)}"><img src="${escape(image)}" alt="${escape(guide?.illustrationAlt ?? source.variation.title)}" loading="lazy"></a>
    <div class="detail">
      <p class="video"><a href="${escape(link.href)}">${escape(source.video.title)}</a><br>${escape(source.video.channel)} · demonstration ${clock(start)}–${clock(end)}</p>
      ${live ? `<details class="live"><summary>Sheet in the app today</summary><img src="${escape(live)}" alt="The current sheet" loading="lazy"></details>` : ""}
      ${demo ? `<img class="frames" src="${escape(demo)}" alt="Key frames from the video's demonstration" loading="lazy">` : "<p>No key frames for this video and window yet.</p>"}
      ${guide ? `<h3>Setup</h3><p>${escape(guide.setup)}</p><h3>Steps</h3><ol>${guide.steps.map((step) => `<li>${escape(step)}</li>`).join("")}</ol><h3>Watch for</h3><p>${escape(guide.avoid)}</p>` : ""}
      ${verdict.text ? `<details${verdict.passed ? "" : " open"}><summary>Review of round ${round}${verdict.matches ? "" : " (for different files than shown)"}</summary><pre>${escape(verdict.text)}</pre></details>` : `<p>Round ${round ?? "live"} has no review.</p>`}
    </div>
  </div>
</article>`;
    },
  );
  const flagged = reviewed.filter((item) => !item.verdict.passed);
  const html = `<title>Exercise guide review</title>
<meta name="claude:viewport-fit-sides" content="cover">
<style>
:root{color-scheme:light dark;--bg:light-dark(#ffffff,#0f1216);--ink:light-dark(#14161a,#e9ecf0);--muted:light-dark(#596170,#a3acb9);--line:light-dark(#dde1e6,#2a3039);--panel:light-dark(#f4f6f8,#171b21);--blue:light-dark(#1f4fd8,#7fa2ff);--warn:light-dark(#a34700,#ffb27a);--ok:light-dark(#17703a,#7fd69c)}
:root[data-theme=light]{color-scheme:light}
:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,sans-serif;overflow-x:clip;margin:0}
.band{padding-block:clamp(24px,4vw,48px);padding-left:max(5vw,16px,env(safe-area-inset-left,0px));padding-right:max(5vw,16px,env(safe-area-inset-right,0px));max-width:1320px;margin:0 auto}
h1{font-size:clamp(32px,5vw,44px);line-height:1.05;letter-spacing:-.02em;margin:0 0 12px}
.lede{max-width:70ch;color:var(--muted);margin:0}
.tally{display:flex;flex-wrap:wrap;gap:8px;margin:20px 0 0;padding:0;list-style:none}
.tally a{display:inline-block;padding:6px 12px;border-radius:999px;border:1px solid var(--line);color:var(--ink);text-decoration:none;font-size:14px}
.tally a.flag{border-color:var(--warn);color:var(--warn)}
.card{border-top:1px solid var(--line);padding-block:28px}
.card header{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px 16px}
h2{font-size:26px;line-height:1.15;letter-spacing:-.01em;margin:0}
.status{font-size:14px;font-weight:600;color:var(--ok)}
.flagged .status{color:var(--warn)}
.meta{color:var(--muted);font-size:14px;margin:4px 0 16px}
.pair{display:grid;grid-template-columns:minmax(0,420px) minmax(0,1fr);gap:28px;align-items:start}
.sheet img{display:block;width:100%;border:1px solid var(--line);border-radius:6px;background:#fff}
.frames{display:block;width:100%;border-radius:6px;margin:12px 0}
.video{margin:0}
.video a{color:var(--blue);font-weight:600}
h3{font-size:15px;margin:16px 0 4px}
.detail p,.detail ol{margin:0}
.detail ol{padding-left:1.3em}
details{margin-top:16px;background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:8px 12px}
summary{cursor:pointer;font-weight:600;font-size:14px}
.live img{display:block;max-width:240px;margin-top:8px;border:1px solid var(--line);border-radius:6px;background:#fff}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.5 ui-monospace,Menlo,monospace;margin:8px 0 0}
@media(max-width:760px){.pair{grid-template-columns:minmax(0,1fr)}.sheet img{max-width:420px}}
</style>
<div class="band">
<h1>Exercise guide review · ${escape(batch)}</h1>
<p class="lede">${reviewed.length - flagged.length} of ${reviewed.length} sheets passed the independent review. ${flagged.length ? `${flagged.length} reached the review limit and need your decision.` : ""} Each sheet sits beside its video, opened at the demonstration, and key frames from that demonstration.</p>
<ul class="tally">${reviewed.map((item) => `<li><a class="${item.verdict.passed ? "" : "flag"}" href="#${escape(item.key)}">${escape(item.source.variation.title)}${item.round === undefined ? "" : ` · round ${item.round}`}</a></li>`).join("")}</ul>
${cards.join("\n")}
</div>`;
  const path = join(directory, "index.html");
  writeFileSync(path, html);
  console.log(path);
}

if (command === "page") page(checked(id, slug, "batch name"), rest);
else {
  const exercise = checked(id, slug, "exercise id");
  const round = () => checked(rest[0], roundPattern, "round");
  if (command === "frames") frames(exercise);
  else if (command === "panels") panels(exercise, round());
  else if (command === "compose") compose(exercise, round());
  else if (command === "snapshot") snapshot(exercise, round());
  else if (command === "approve") approve(exercise, round());
  else if (command === "install") await install(exercise);
  else if (command === "record") record(exercise);
  else throw new Error(`Unknown command ${command ?? "(none)"}.`);
}
