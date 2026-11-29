/**
 * Builds exercise guide sheets from `guide-sources/<id>.json`.
 *
 *   bun scripts/guides.ts frames <id>             download the video, cut key frames
 *   bun scripts/guides.ts prompt <id>             print the sheet prompt
 *   bun scripts/guides.ts generate <id> <round> [--from <png>] [--fix <text> | --fix-file <path>]
 *   bun scripts/guides.ts panels <id> <round> [--only v1-2,...] [--fix-file <path>] [--base <round>] [--revise] [--pose v1-2=<png>] [--engine codex|agy]
 *                                                draw a sheet frame by frame
 *   bun scripts/guides.ts compose <id> <round>    lay those frames out as a sheet
 *   bun scripts/guides.ts page <batch> <id>...    write a batch review page
 *   bun scripts/guides.ts install <id> <round> <rounds-reviewed> <reviewer> [--accepted]
 *
 * Generation runs OpenAI's image model through `codex exec` and its built-in
 * image tool, signed in with a ChatGPT account. A round with `--from` edits
 * the previous sheet and `--fix` lists what to correct. Work files go to
 * FITNESS_GUIDE_WORK (default ~/.cache/bent-fitness-guides); video frames
 * stay there and are never committed.
 *
 * Each round is reviewed against the guide text, the variation and the key
 * frames before `install` copies it into public/exercise-guides, crops the
 * thumbnail and records the checksums that tests/guide-sources.test.ts checks.
 */
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { guides } from "@bent/fitness-contracts/guides";
import type { Guide } from "@bent/fitness-contracts/guides";
import { catalogueEntry } from "@bent/fitness-contracts/catalogue";
import type { CatalogueExercise } from "@bent/fitness-contracts/catalogue";
import {
  panelPrompt,
  guideChecksum,
  guidesDirectory,
  illustrationChecksum,
  readSource,
  sheetPrompt,
  sourcesDirectory,
} from "./guide-source";

const work =
  process.env.FITNESS_GUIDE_WORK ??
  join(homedir(), ".cache/bent-fitness-guides");
const [command, id, ...rest] = process.argv.slice(2);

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
function option(name: string) {
  const index = rest.indexOf(name);
  return index === -1 ? undefined : rest[index + 1];
}
const escape = (value: string) =>
  value.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

function frames(id: string) {
  const source = readSource(id);
  const directory = folder(id, "video");
  const video = join(directory, "video.mp4");
  if (!existsSync(video))
    run(
      "yt-dlp",
      [
        "-q",
        "-f",
        "bv*[height<=480][ext=mp4]/b[height<=480]",
        "-o",
        "video.%(ext)s",
        "--write-info-json",
        "--write-auto-subs",
        "--sub-langs",
        "en",
        "--convert-subs",
        "srt",
        `https://www.youtube.com/watch?v=${source.video.id}`,
      ],
      { cwd: directory },
    );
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
    video,
    "-vf",
    `fps=1/${step},scale=480:-1,tile=4x4`,
    "-frames:v",
    "1",
    join(directory, "demo.png"),
  ]);
  console.log(join(directory, "demo.png"));
}

/** Runs OpenAI's image model once through `codex exec` and saves the PNG to `output`. */
function image(
  prompt: string,
  output: string,
  { edit, reference }: { edit?: string; reference?: string } = {},
) {
  const references = [edit, reference].filter((path): path is string => !!path);
  const instruction = [
    "Use your built-in image generation tool exactly once.",
    edit && reference
      ? "Edit the first attached image, using it as the edit target, with the prompt below. The second attached image is a video frame used only as a pose reference: copy the body and joint angles it shows (torso angle, hip, knee, elbow and arm positions), but keep the first image's illustration style, person, clothing, camera, framing and equipment. Never copy the photo's look, background, logos or text."
      : edit
        ? "Edit the attached image, using it as the edit target, with the prompt below."
        : reference
          ? "Generate a new image with the prompt below, using the attached image only as a reference for the person, clothing and equipment."
          : "Generate a new image with the prompt below.",
    "Pass the prompt verbatim. Do not add to it, shorten it or describe the result.",
    `When the image is saved, copy that PNG file to ${output} and reply with that path only.`,
    "",
    "PROMPT:",
    prompt,
  ].join("\n");
  // The image service occasionally refuses a harmless exercise frame; one
  // retry usually succeeds. `--engine agy` draws with Gemini's image model
  // through the Antigravity CLI instead of OpenAI's through Codex.
  const engine = option("--engine") ?? "codex";
  for (let attempt = 1; attempt <= 2 && !existsSync(output); attempt++)
    if (engine === "agy")
      run("agy", [
        "-p",
        [
          "Use your image-generator subagent exactly once.",
          ...references.map(
            (reference, index) =>
              `Attached image ${index + 1} is the file ${reference}.`,
          ),
          instruction.replace(
            "Use your built-in image generation tool exactly once.\n",
            "",
          ),
          "Save the result as a PNG file.",
        ].join("\n"),
        "--model",
        option("--agy-model") ?? "gemini-4-neon-high",
        "--dangerously-skip-permissions",
        "--add-dir",
        join(output, ".."),
        ...references.flatMap((reference) => [
          "--add-dir",
          join(reference, ".."),
        ]),
      ]);
    else
      run("codex", [
        "exec",
        "--skip-git-repo-check",
        "--dangerously-bypass-approvals-and-sandbox",
        "-C",
        join(output, ".."),
        ...references.flatMap((reference) => ["-i", reference]),
        "--",
        instruction,
      ]);
  if (!existsSync(output)) throw new Error(`No image was saved to ${output}.`);
  const size = spawnSync(
    "sips",
    ["-g", "pixelWidth", "-g", "pixelHeight", output],
    {
      encoding: "utf8",
    },
  ).stdout;
  return {
    width: Number(/pixelWidth: (\d+)/.exec(size)?.[1]),
    height: Number(/pixelHeight: (\d+)/.exec(size)?.[1]),
  };
}

function generate(id: string, round: string) {
  const source = readSource(id);
  const directory = folder(id);
  const from = option("--from");
  const fixFile = option("--fix-file");
  const fix = fixFile ? readFileSync(fixFile, "utf8") : option("--fix");
  const output = join(directory, `round-${round}.png`);
  const base = sheetPrompt(source);
  const prompt = from
    ? `Edit the attached exercise instruction plate. Correct only the problems listed below and keep everything else: layout, labels, typography, style, person, equipment and the correct frames.\n\nProblems to correct:\n${fix ?? ""}\n\nThe finished plate must still satisfy this full specification:\n\n${base}`
    : base;
  writeFileSync(join(directory, `round-${round}.prompt.txt`), prompt);
  const { width, height } = image(prompt, output, { edit: from });
  if (Math.abs(height / width - 1.5) > 0.02)
    throw new Error(
      `The sheet is ${width}×${height}; generate a 2:3 portrait sheet.`,
    );
  if (width !== 1024) run("sips", ["-z", "1536", "1024", output]);
  console.log(output);
}

/**
 * Draws a sheet one frame at a time, so the parts that stay still in the
 * exercise stay still on the sheet. Each view's first frame is drawn, and
 * its other two frames are edits of it that move only what the exercise
 * moves. The second view's first frame uses the first view's as a
 * reference for the person and equipment. `--only v1-2,v2-3` redraws just
 * those frames (with `--fix-file` notes) and copies the rest from the
 * previous round. `compose` then lays the frames out as a sheet.
 */
function panels(id: string, round: string) {
  const source = readSource(id);
  const directory = folder(id, `round-${round}`);
  const previous = join(
    work,
    id,
    `round-${option("--base") ?? Number(round) - 1}`,
  );
  const only = option("--only")?.split(",");
  const fixFile = option("--fix-file");
  const fix = fixFile ? readFileSync(fixFile, "utf8") : "";
  // A note line starting with [v1-1,v2-3] applies only to those frames.
  const notesFor = (name: string) => {
    const lines = fix
      .split("\n")
      .filter((line) => line.trim())
      .flatMap((line) => {
        const scoped = /^\s*\[([\w\s,-]+)\]\s*(.*)$/.exec(line);
        if (!scoped) return [line];
        const frames = scoped[1]!.split(",").map((frame) => frame.trim());
        return frames.includes(name) ? [scoped[2]!] : [];
      });
    return lines.length
      ? `\n\nCorrect these problems from the previous attempt:\n${lines.join("\n")}`
      : "";
  };
  // --pose v1-2=<frame.png> attaches a video frame as a pose reference.
  const poses = new Map(
    rest.flatMap((value, index) =>
      rest[index - 1] === "--pose"
        ? [value.split("=") as [string, string]]
        : [],
    ),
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
            : `Edit the attached exercise illustration frame to show the next phase of the movement.\n\nKeep EXACTLY as they are: the camera, framing and scale, the white background, the person's face, build and clothing, the equipment and its position, and these parts of the body, which do not move in this exercise: ${source.variation.fixed}.\n\nChange only the moving parts so the frame shows: ${source.variation.phases[phase - 1]!.pose}\n\nAdd one small cobalt-blue arrow beside the moving part, pointing along its real path in this camera view. No text, letters or numbers.${notes}`;
        writeFileSync(output.replace(/\.png$/, ".prompt.txt"), prompt);
        image(
          prompt,
          output,
          correct
            ? { edit: earlier, reference: poses.get(name) }
            : phase === 1
              ? { reference: view === 2 ? firstOfView1 : undefined }
              : { edit: first, reference: poses.get(name) },
        );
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

function install(id: string, round: string, rounds: string, reviewer: string) {
  const guide = guides.find((item) => item.id === id);
  if (!guide) throw new Error(`Add the ${id} guide to guides.ts first.`);
  const sheet = join(work, id, `round-${round}.png`);
  const target = fileURLToPath(new URL(`${id}.png`, guidesDirectory));
  copyFileSync(sheet, target);
  const path = new URL(`${id}.json`, sourcesDirectory);
  const source = readSource(id);
  thumbnail(
    target,
    fileURLToPath(new URL(`thumbs/${id}.jpg`, guidesDirectory)),
    source.thumbTop,
    source.thumbHeight,
  );
  const today = new Date().toISOString().slice(0, 10);
  source.checksums = {
    guide: guideChecksum(guide),
    illustration: illustrationChecksum(id),
  };
  source.review = {
    reviewer,
    rounds: Number(rounds),
    result: rest.includes("--accepted") ? "accepted" : "passed",
    reviewed: today,
    approved: today,
  };
  writeFileSync(path, JSON.stringify(source, null, 2) + "\n");
  console.log(`Installed ${id} from round ${round}.`);
}

/**
 * A review page with each candidate sheet beside its video, key frames,
 * guide and latest review. Name an exercise as `<id>` for its latest round
 * or `<id>:<round>` for another. Images are copied next to the page so the
 * folder can be shared as it is.
 */
function page(batch: string, items: string[]) {
  const directory = folder("batches", batch);
  const reviewed = items.map((item) => {
    const [id = item, chosen] = item.split(":");
    const files = existsSync(join(work, id)) ? readdirSync(join(work, id)) : [];
    const rounds = files
      .map((name) => /^round-(\d+)\.png$/.exec(name)?.[1])
      .filter((round): round is string => round !== undefined)
      .map(Number)
      .sort((a, b) => a - b);
    const round = chosen ? Number(chosen) : rounds.at(-1);
    const last = rounds.at(-1);
    const verdictFile = last ? join(work, id, `verdict-${last}.md`) : "";
    const verdict = existsSync(verdictFile)
      ? readFileSync(verdictFile, "utf8").trim()
      : "";
    const passed = /VERDICT:\s*\**\s*PASS/.test(verdict);
    return { id, round, rounds: rounds.length, verdict, passed };
  });
  const cards = reviewed.map(({ id, round, rounds, verdict, passed }) => {
    const source = readSource(id);
    // Exercises not yet in the catalogue are staged as batch records.
    const staged = join(work, "batch-1", `${id}.json`);
    const draft = existsSync(staged)
      ? (JSON.parse(readFileSync(staged, "utf8")) as {
          guide: Guide;
          catalogue: CatalogueExercise;
        })
      : undefined;
    const guide = guides.find((item) => item.id === id) ?? draft?.guide;
    const entry = catalogueEntry(id) ?? draft?.catalogue;
    const sheet = round
      ? join(work, id, `round-${round}.png`)
      : fileURLToPath(new URL(`${id}.png`, guidesDirectory));
    const image = `${id}-sheet.jpg`;
    run("ffmpeg", [
      "-loglevel",
      "error",
      "-y",
      "-i",
      sheet,
      "-q:v",
      "3",
      join(directory, image),
    ]);
    const liveSource = fileURLToPath(new URL(`${id}.png`, guidesDirectory));
    const live = existsSync(liveSource) ? `${id}-live.jpg` : undefined;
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
    const demoSource = join(work, id, "video", "demo.png");
    const demo = existsSync(demoSource) ? `${id}-frames.jpg` : undefined;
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
    const link = `https://www.youtube.com/watch?v=${source.video.id}&t=${start}s`;
    const status = passed
      ? `Passed review in round ${rounds}`
      : `Flagged after ${rounds} rounds · showing round ${round}`;
    const meta = entry
      ? `${entry.equipment.map((item) => item.replace(/-/g, " ")).join(", ") || "floor"} · ${entry.load} load · ${entry.pattern.replace(/-/g, " ")} · ${entry.level}`
      : "";
    return `<article id="${id}" class="card${passed ? "" : " flagged"}">
  <header><h2>${escape(source.variation.title)}</h2><span class="status">${status}</span></header>
  <p class="meta">${escape(meta)}</p>
  <div class="pair">
    <a class="sheet" href="${image}"><img src="${image}" alt="${escape(guide?.illustrationAlt ?? source.variation.title)}" loading="lazy"></a>
    <div class="detail">
      <p class="video"><a href="${link}">${escape(source.video.title)}</a><br>${escape(source.video.channel)} · demonstration ${clock(start)}–${clock(end)}</p>
      ${live ? `<details class="live"><summary>Sheet in the app today</summary><img src="${live}" alt="The current sheet" loading="lazy"></details>` : ""}
      ${demo ? `<img class="frames" src="${demo}" alt="Key frames from the video's demonstration" loading="lazy">` : ""}
      ${guide ? `<h3>Setup</h3><p>${escape(guide.setup)}</p><h3>Steps</h3><ol>${guide.steps.map((step) => `<li>${escape(step)}</li>`).join("")}</ol><h3>Watch for</h3><p>${escape(guide.avoid)}</p>` : ""}
      ${verdict ? `<details${passed ? "" : " open"}><summary>Latest review</summary><pre>${escape(verdict)}</pre></details>` : ""}
    </div>
  </div>
</article>`;
  });
  const flagged = reviewed.filter((item) => !item.passed);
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
<ul class="tally">${reviewed.map((item) => `<li><a class="${item.passed ? "" : "flag"}" href="#${item.id}">${escape(readSource(item.id).variation.title)}</a></li>`).join("")}</ul>
${cards.join("\n")}
</div>`;
  const path = join(directory, "index.html");
  writeFileSync(path, html);
  console.log(path);
}

if (!id) throw new Error("Name a command and an exercise id or batch.");
if (command === "frames") frames(id);
else if (command === "prompt") console.log(sheetPrompt(readSource(id)));
else if (command === "generate") generate(id, rest[0] ?? "1");
else if (command === "install")
  install(id, rest[0] ?? "1", rest[1] ?? "1", rest[2] ?? "gpt-6.2-sol");
else if (command === "page") page(id, rest);
else if (command === "panels") panels(id, rest[0] ?? "1");
else if (command === "compose") compose(id, rest[0] ?? "1");
else throw new Error(`Unknown command ${command}.`);
