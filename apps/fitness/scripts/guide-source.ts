/**
 * Exercise guide sources: the video each guide follows, the variation that
 * video demonstrates, and checksums of the reviewed guide text, source,
 * illustration and thumbnail. `bun scripts/guides.ts` builds sheets from
 * these records, and `tests/guide-sources.test.ts` fails when any of them
 * changes without a new reviewed source.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import type { Guide } from "@bent/fitness-contracts/guides";

/** Exercise ids, batch names and other path parts: lowercase words joined by hyphens. */
export const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const text = z.string().min(1).max(2000);
const phase = z.object({ label: text, pose: text }).strict();
const sha = z.string().regex(/^([0-9a-f]{64})?$/);

const guideSource = z
  .object({
    id: z.string().regex(slug),
    video: z
      .object({
        id: z.string().regex(/^[\w-]{11}$/),
        title: text,
        channel: text,
        /** Seconds into the video where the clearest demonstration reps run. */
        demo: z.tuple([z.number().nonnegative(), z.number().positive()]),
      })
      .strict(),
    /** The exact variation the video demonstrates. Guide text and sheet follow it. */
    variation: z
      .object({
        title: text,
        summary: text,
        equipment: text,
        position: text,
        grip: text,
        range: text,
        views: z.tuple([text, text]),
        viewDetails: z.tuple([text, text]),
        phases: z.tuple([phase, phase, phase]),
        footer: z.array(text).min(1).max(4),
        /** Body parts and equipment that stay still, for sheets drawn frame by frame. */
        fixed: text.optional(),
      })
      .strict(),
    /** Where row 2 starts on the sheet, for the thumbnail; 590 when unset. */
    thumbTop: z.number().int().min(0).max(1124).optional(),
    /** Row 2's height when it isn't 412; the thumbnail is padded to size. */
    thumbHeight: z.number().int().min(100).max(412).optional(),
    checksums: z
      .object({
        guide: sha,
        source: sha,
        illustration: sha,
        thumbnail: sha,
      })
      .strict(),
    /** The sheet's review. A guide without an illustration has none yet. */
    review: z
      .object({
        reviewer: z.string(),
        rounds: z.number().int().min(0),
        /**
         * `passed` when the reviewer passed the sheet, `accepted` when the
         * owner approved the closest round after the review limit.
         */
        result: z.enum(["passed", "accepted"]),
        /** The date of the review of the installed round. */
        reviewed: z.string(),
        /** The date the owner approved the sheet. */
        approved: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type GuideSource = z.infer<typeof guideSource>;
/** Drafts are checked for everything except their install record. */
const draftSource = guideSource
  .omit({ checksums: true, review: true })
  .extend({ checksums: z.unknown(), review: z.unknown() });

export const sourcesDirectory = new URL("../guide-sources/", import.meta.url);
/** Video frames, rounds and other work files, never committed. */
export const workDirectory =
  process.env.FITNESS_GUIDE_WORK ??
  join(homedir(), ".cache/bent-fitness-guides");
/**
 * The lock that installs, records and manifest changes take, beside the
 * contracts file so every run in this checkout shares it whatever its work
 * folder.
 */
export const installLock = fileURLToPath(
  new URL(
    "../../../packages/fitness-contracts/src/guides.ts.install-lock",
    import.meta.url,
  ),
);
/** Runs `work` holding the install lock. */
export async function withInstallLock<T>(work: () => T | Promise<T>) {
  try {
    mkdirSync(installLock);
  } catch {
    throw new Error(
      `Another install is running; remove ${installLock} if it isn't.`,
    );
  }
  try {
    return await work();
  } finally {
    try {
      rmSync(installLock, { recursive: true, force: true });
    } catch {
      console.error(`Remove ${installLock} before the next install.`);
    }
  }
}
/**
 * The local copy of every file the asset bucket serves, laid out as the
 * manifest names them. `bun scripts/guide-pictures.ts restore` fills it.
 */
export const picturesDirectory = pathToFileURL(
  `${process.env.FITNESS_GUIDE_PICTURES ?? join(workDirectory, "pictures")}/`,
);

/** A file's contents, or undefined when it doesn't exist. */
export function readIfPresent(path: string | URL) {
  try {
    return readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function parse(path: string | URL, id: string, draft = false) {
  return parseText(readFileSync(path, "utf8"), path, id, draft);
}

function parseText(
  text: string,
  path: string | URL,
  id: string,
  draft: boolean,
) {
  const json: unknown = JSON.parse(text);
  const source = draft
    ? (draftSource.parse(json) as GuideSource)
    : guideSource.parse(json);
  if (source.id !== id) throw new Error(`${path} describes ${source.id}.`);
  return source;
}

/** The committed source record for `id`. Tests read only these. */
export function readCommittedSource(id: string): GuideSource {
  if (!slug.test(id)) throw new Error(`${id} is not a valid exercise id.`);
  return parse(new URL(`${id}.json`, sourcesDirectory), id);
}

/**
 * A guide's source record for the pipeline. FITNESS_GUIDE_SOURCES names a
 * folder of draft records for exercises not yet in the catalogue; those are
 * read first.
 */
export function readSource(id: string): GuideSource {
  if (!slug.test(id)) throw new Error(`${id} is not a valid exercise id.`);
  const drafts = process.env.FITNESS_GUIDE_SOURCES;
  const draft = drafts ? join(drafts, `${id}.json`) : undefined;
  const contents = draft ? readIfPresent(draft) : undefined;
  return draft && contents
    ? parseText(contents.toString("utf8"), draft, id, true)
    : readCommittedSource(id);
}

export const sha256 = (value: string | Buffer) =>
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

/** A checksum of the reviewed inputs: the video, its demonstration and the variation. */
export function sourceChecksum(source: GuideSource) {
  return sha256(
    JSON.stringify([
      source.video,
      source.variation,
      source.thumbTop ?? null,
      source.thumbHeight ?? null,
    ]),
  );
}

/**
 * The files for one revision of a guide, as the manifest names them: the
 * approved sheet and its thumbnail, and the AVIF copies both apps load.
 */
export function illustrationFiles(id: string, revision: string) {
  return {
    sheet: `${id}-${revision}.png`,
    thumbnail: `thumbs/${id}-${revision}.jpg`,
    encodedSheet: `${id}-${revision}.avif`,
    encodedThumbnail: `thumbs/${id}-${revision}.avif`,
  };
}

/**
 * The snapshot a review covers: the candidate sheet, guide text and source.
 * A verdict names it, and approval requires the same snapshot.
 */
export function snapshotChecksum(parts: {
  sheet: string;
  guide: string;
  source: string;
  video: string;
}) {
  return sha256(
    JSON.stringify([parts.sheet, parts.guide, parts.source, parts.video]),
  );
}

/** The revision image URLs carry: it changes whenever the sheet or thumbnail does. */
export function illustrationRevision(illustration: string, thumbnail: string) {
  return sha256(illustration + thumbnail).slice(0, 10);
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
