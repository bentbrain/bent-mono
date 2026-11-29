/**
 * Exercise guide sources: the video each guide follows, the variation that
 * video demonstrates, and checksums of the reviewed guide text and
 * illustration. `bun scripts/guides.ts` builds sheets from these records,
 * and `tests/guide-sources.test.ts` fails when a guide, its video or its
 * illustration changes without a new reviewed source.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Guide } from "@bent/fitness-contracts/guides";

export type GuideSource = {
  id: string;
  video: {
    id: string;
    title: string;
    channel: string;
    /** Seconds into the video where the clearest demonstration reps run. */
    demo: [start: number, end: number];
  };
  /** The exact variation the video demonstrates. Guide text and sheet follow it. */
  variation: {
    title: string;
    summary: string;
    equipment: string;
    position: string;
    grip: string;
    range: string;
    views: [string, string];
    viewDetails: [string, string];
    phases: [Phase, Phase, Phase];
    footer: string[];
    /** Body parts and equipment that stay still, for sheets drawn frame by frame. */
    fixed?: string;
  };
  /** Where row 2 starts on the sheet, for the thumbnail; 590 when unset. */
  thumbTop?: number;
  /** Row 2's height when it isn't 412; the thumbnail is padded to size. */
  thumbHeight?: number;
  checksums: { guide: string; illustration: string };
  review: {
    reviewer: string;
    rounds: number;
    /**
     * `passed` when the reviewer passed the sheet, `accepted` when the owner
     * approved the closest round after the review limit.
     */
    result: "passed" | "accepted";
    /** The date of the last review. */
    reviewed: string;
    /** The date the owner approved the sheet. */
    approved: string;
  };
};
type Phase = { label: string; pose: string };

export const sourcesDirectory = new URL("../guide-sources/", import.meta.url);
export const guidesDirectory = new URL(
  "../public/exercise-guides/",
  import.meta.url,
);

/**
 * A guide's source record. FITNESS_GUIDE_SOURCES names a folder of draft
 * records for exercises not yet in the catalogue; those are read first.
 */
export function readSource(id: string): GuideSource {
  const drafts = process.env.FITNESS_GUIDE_SOURCES;
  const draft = drafts ? join(drafts, `${id}.json`) : undefined;
  const path =
    draft && existsSync(draft)
      ? draft
      : new URL(`${id}.json`, sourcesDirectory);
  return JSON.parse(readFileSync(path, "utf8")) as GuideSource;
}

const sha256 = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");

/** A checksum of everything a guide tells the reader. */
export function guideChecksum(guide: Guide) {
  return sha256(
    JSON.stringify([
      guide.id,
      guide.setup,
      guide.steps,
      guide.avoid,
      guide.illustrationAlt,
      guide.video,
      guide.credit,
    ]),
  );
}

export function illustrationChecksum(id: string) {
  return sha256(readFileSync(new URL(`${id}.png`, guidesDirectory)));
}

/** The image prompt for a sheet in the house style. */
export function sheetPrompt(source: GuideSource) {
  const { variation } = source;
  const [first, second] = variation.views;
  return [
    `Create an anatomically accurate exercise instruction plate for ${variation.title.toUpperCase()}. Prioritize believable human anatomy and correct technique over stylization.`,
    "Style: portrait 1024x1536, white background, fine black outlines with soft gray shading, clean technical illustration, no photorealism. One same proportionate athletic adult in all SIX frames: cobalt blue fitted t-shirt, dark charcoal shorts, gray athletic shoes, short dark hair. Simple gray and black equipment.",
    `Layout: two columns x three rows of separate frames with generous gutters and thin light-gray dividers. Header in large bold black sans-serif: "${variation.title}". Column labels in light-gray rounded pills above each column: "${first}" and "${second}". Row labels in light-gray rounded pills at the top left of each row: "${variation.phases.map((phase) => phase.label).join('", "')}".`,
    `The exercise, matching exactly the variation in the reference video: ${variation.summary}`,
    `Equipment: ${variation.equipment}`,
    `Body position and support: ${variation.position}`,
    `Grip: ${variation.grip}`,
    `Range of motion: ${variation.range}`,
    `Left column (${first}): ${variation.viewDetails[0]}`,
    `Right column (${second}): ${variation.viewDetails[1]}`,
    ...variation.phases.map(
      (phase, index) => `Row ${index + 1} (${phase.label}): ${phase.pose}`,
    ),
    "Both columns show the SAME pose in each row from their two cameras. Limb lengths stay constant across frames, joints are realistic, and there are no extra or missing limbs, hands or feet. Equipment keeps its size and position within each column, and feet stay where they are unless the exercise moves them. Row 3 is a clearly different, in-between position: about halfway between rows 1 and 2, never a copy of row 1.",
    "Machines and cables behave like real ones: levers are rigid, pivot on fixed points and keep the same shape in every frame; frames and seats never move; cables run straight and taut from their pulleys to the handles; when a handle moves away from its rest position, the selected weight plates lift off the stack.",
    "Small cobalt-blue arrows in rows 2 and 3 only, beside the moving part and pointing along its real path in that camera view (toward or away from the camera is shown with perspective).",
    `Footer in a light-gray rounded bar with exactly this text: "${variation.footer.join(" · ")}". No other text, numbers, logos or watermarks.`,
  ].join("\n\n");
}

/** The image prompt for one frame of a sheet drawn frame by frame. */
export function panelPrompt(
  source: GuideSource,
  view: 0 | 1,
  phase: 0 | 1 | 2,
  referenced = true,
) {
  const { variation } = source;
  return [
    `Create ONE frame of an anatomically accurate exercise instruction illustration for ${variation.title.toUpperCase()}. Prioritize believable human anatomy and correct technique over stylization.`,
    "Style: square 1024x1024, plain white background, fine black outlines with soft gray shading, clean technical illustration, no photorealism. One proportionate athletic adult: cobalt blue fitted t-shirt, dark charcoal shorts, gray athletic shoes, short dark hair. Simple gray and black equipment.",
    "Framing: the whole body and all of the equipment in view with a small white margin on every side, centred, filling most of the frame. No text, letters, numbers, labels, borders or arrows.",
    `The exercise, matching exactly the variation in the reference video: ${variation.summary}`,
    `Equipment: ${variation.equipment}`,
    `Body position and support: ${variation.position}`,
    `Grip: ${variation.grip}`,
    `Camera (${variation.views[view]}): ${variation.viewDetails[view]}`,
    `Pose: ${variation.phases[phase]!.pose}`,
    view === 1 && referenced
      ? "The attached image shows the same person, clothing, equipment and pose from the other camera. Match them exactly; only the camera changes."
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
