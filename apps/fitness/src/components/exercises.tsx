import { useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Button } from "@bent/ui/sdk/button";
import {
  lastExercise,
  loadTag,
  loadWording,
  setResult,
  settingsId,
} from "@bent/fitness-contracts/domain";
import type {
  CustomExercise,
  Exercise,
  Settings,
} from "@bent/fitness-contracts/domain";
import {
  catalogueLinkFor,
  customExerciseFor,
  demonstrationSearchUrl,
  guideExerciseId,
  exerciseNameFor,
  libraryExercises,
  linkToCatalogue,
} from "@bent/fitness-contracts/custom";
import {
  guideIllustrated,
  guideImagePath,
  guides,
  guideThumbPath,
} from "@bent/fitness-contracts/guides";
import { formatDuration } from "@bent/fitness-contracts/timing";
import { routineAddition, storedExercises } from "@bent/fitness-contracts";
import { catalogue } from "@bent/fitness-contracts/catalogue";
import { useAccount } from "./account-context";
import { Icon } from "./icons";
import { Dialog } from "@ui-sdk/react/dialog";
import { cn } from "@bent/ui/utils";
import { IllustrationReport } from "./illustration-report";
import { Badge } from "./ui/badge";
import { Card } from "./ui/card";
import { Page, PageHeader, PageTitle, backLinkClass } from "./ui/page";
import {
  SheetBackdrop,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
  sheetCloseClass,
} from "./ui/sheet";
import { textLinkVariants } from "./ui/text-link";

const guideFor = (id: string) => guides.find((guide) => guide.id === id);
const nameFor = (settings: Settings, id: string) =>
  exerciseNameFor(settings, id) ?? "Exercise";
/** How exercises an assistant wrote for the account are labelled. */
export const writtenLabel = "Written by your assistant";

/** "3 × 8–12 reps each side · 2:00 rest" */
export function prescriptionText(exercise: Exercise) {
  const unit =
    exercise.mode === "seconds"
      ? exercise.side
        ? "seconds each side"
        : "seconds"
      : exercise.side
        ? "reps each side"
        : "reps";
  const tag = loadTag(exercise);
  return `${exercise.sets} × ${exercise.min}–${exercise.max} ${unit}${tag ? ` · ${tag}` : ""} · ${formatDuration(exercise.rest)} rest`;
}

/** How to record the exercise, in plain words. */
function recordingNotes(exercise: Exercise) {
  if (exercise.mode === "seconds")
    return exercise.side
      ? "Hold each side for time. Log the seconds for left and right."
      : "Hold for time. Log the seconds you held with good form.";
  // The note names no unit, so either unit reads the same.
  const { note } = loadWording(exercise, "kg");
  return exercise.side
    ? `${note} Log the reps for your left and right side separately.`
    : `${note} Log the reps you completed with control.`;
}

/** The middle frames of an exercise illustration, as a small picture. */
export function ExerciseThumb({
  id,
  className,
}: {
  id: string;
  /** Overrides the 56px width or the frame, such as for a full-width tile. */
  className?: string;
}) {
  const thumb = guideThumbPath(id);
  // The illustrations are drawn on white, so their frame stays white in
  // dark mode too.
  const frame =
    "relative block aspect-5/4 w-14 flex-none overflow-hidden rounded-md border border-border";
  return thumb ? (
    <span
      data-slot="exercise-thumb"
      className={cn(frame, "bg-white", className)}
    >
      <img
        className="block size-full object-cover object-left"
        src={thumb}
        alt=""
        width={512}
        height={206}
        loading="lazy"
        decoding="async"
      />
    </span>
  ) : (
    <span
      data-slot="exercise-thumb"
      data-empty=""
      className={cn(
        frame,
        "grid place-items-center bg-muted text-muted-foreground",
        className,
      )}
      aria-hidden="true"
    >
      <Icon name="exercises" size={28} />
    </span>
  );
}

/** A guide's subheadings, such as Set up and Move. */
const guideHeading = "m-0 text-card-title";
const guideText = "m-0 text-secondary-foreground";
const noteClass = "m-0 text-sm text-muted-foreground";
/**
 * The guide's text column: 12px between paragraphs, 24px before each
 * heading, 8px after one and after the video link, 20px before the facts.
 */
const copyClass =
  "grid min-w-0 content-start gap-3 [&>:is(h2,h3)]:mt-3 [&>:is(h2,h3)+*]:-mt-1 [&>[data-slot=fact-list]]:mt-2 [&>a+p]:-mt-1";

/**
 * The picture beside the text from 1024px on the Exercises page, or from
 * 640px in a sheet. A guide without a picture keeps to a readable width.
 */
function detailClass(pictured: boolean, headingLevel: 2 | 3) {
  return cn(
    "grid min-w-0 gap-5",
    !pictured
      ? "max-w-prose"
      : headingLevel === 2
        ? "lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] lg:items-start lg:gap-8"
        : "sm:grid-cols-[15rem_minmax(0,1fr)] sm:items-start sm:gap-6",
  );
}

/** A tutorial or demonstration link: an ink card with a volt play mark. */
const videoLinkClass =
  "relative flex min-h-12 w-fit max-w-full items-center gap-3 rounded-md bg-ink py-2 pr-4.5 pl-2.5 text-ink-foreground no-underline transition-colors hover:bg-ink-hover";

function VideoLinkLabel({ title, credit }: { title: string; credit: string }) {
  return (
    <>
      <span className="grid size-8 flex-none place-items-center rounded-full bg-volt text-volt-foreground">
        <Icon name="play" size={14} />
      </span>
      <span className="grid min-w-0 gap-0.5">
        <span className="text-[0.9375rem] leading-snug font-semibold wrap-anywhere">
          {title}
          <span className="sr-only"> · </span>
          <span aria-hidden>{"\u00a0↗"}</span>
        </span>
        <span className="text-meta leading-snug text-balance wrap-anywhere text-ink-muted">
          {credit}
        </span>
      </span>
    </>
  );
}

/** How to record an exercise, each routine's prescription and the last result. */
function RecordingFacts({
  id,
  fallback,
  prescription,
  headingLevel,
}: {
  id: string;
  fallback: Exercise | undefined;
  /** The prescription being planned or logged, when the guide opened from one. */
  prescription?: Exercise;
  headingLevel: 2 | 3;
}) {
  const { settings, sync } = useAccount();
  const Heading = headingLevel === 2 ? "h2" : "h3";
  const inPlan = settings.routines.flatMap((routine) =>
    routine.exercises
      .filter((exercise) => exercise.id === id)
      .map((exercise) => ({ routine: routine.name, exercise })),
  );
  const measured = prescription ?? inPlan[0]?.exercise ?? fallback;
  const previous = lastExercise(
    sync.records,
    prescription?.id ?? id,
    settings.exerciseLinks,
    measured,
  );
  if (!measured) return null;
  return (
    <div
      data-slot="fact-list"
      className="grid gap-3 rounded-md border border-accent-border bg-accent p-4 text-accent-foreground [&>:is(h2,h3)+*]:-mt-1"
    >
      <Heading className={guideHeading}>How to record it</Heading>
      <p className="m-0">{recordingNotes(measured)}</p>
      {inPlan.length ? (
        <ul className="m-0 grid list-disc gap-1 pl-4.5">
          {inPlan.map(({ routine, exercise }) => (
            <li key={routine}>
              <strong>{routine}</strong> · {prescriptionText(exercise)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-sm text-muted-foreground">
          Not in your routines.{" "}
          {routineAddition(measured.id, sync.storedContract).text}
        </p>
      )}
      <p className="m-0 text-sm font-medium">
        Last time:{" "}
        {previous
          ? previous.sets
              .map((set) =>
                setResult(set, previous.prescription, settings.units),
              )
              .join(" · ")
          : "Not recorded yet"}
      </p>
    </div>
  );
}

/** Set up, Move and Watch for, from a guide or a written exercise. */
function GuideText({
  setup,
  steps,
  avoid,
  headingLevel,
}: {
  setup: string;
  steps: string[];
  avoid: string;
  headingLevel: 2 | 3;
}) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <>
      <Heading className={guideHeading}>Set up</Heading>
      <p className={guideText}>{setup}</p>
      <Heading className={guideHeading}>Move</Heading>
      <ol className="m-0 grid list-decimal gap-2 pl-5.5 text-secondary-foreground marker:font-bold marker:text-emphasis">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <Heading className={guideHeading}>Watch for</Heading>
      <p className={guideText}>{avoid}</p>
    </>
  );
}

/**
 * Offers to switch a written exercise to the catalogue entry that now
 * covers it, then opens that entry's guide.
 */
function CatalogueLinkOffer({ id }: { id: string }) {
  const { settings, sync } = useAccount();
  const navigate = useNavigate();
  // Switch only to entries Fitness can store, so the save isn't refused.
  const entries = storedExercises(catalogue, sync.storedContract);
  const link = catalogueLinkFor(settings, id, entries);
  if (!link) return null;
  const pictured = guideIllustrated(link.entry.id);
  function relink() {
    const latest = sync.latest(settingsId);
    if (latest.data?.kind !== "settings") return;
    const current = catalogueLinkFor(latest.data, id, entries);
    if (!current) return;
    if (
      sync.put(
        linkToCatalogue(latest.data, id, current.entry),
        settingsId,
        latest.revision,
      )
    )
      void navigate({ to: "/guides", search: { exercise: current.entry.id } });
  }
  return (
    <Card
      tone="accent"
      data-slot="catalogue-link"
      className="max-w-prose items-start gap-2"
    >
      <h2 className="m-0 text-card-title">
        {pictured
          ? "A guide with pictures is available"
          : "A catalogue guide is available"}
      </h2>
      <p className="m-0">
        {link.entry.name} has {pictured ? "an illustrated" : "a written"} guide
        and a tutorial video. Use it in your routines and planned sessions in
        place of this one. Workouts you recorded keep their results.
      </p>
      <Button
        appearance="primary"
        data-agent-confirm={`Replaces ${link.custom.name} with ${link.entry.name} in your routines and planned sessions`}
        onClick={relink}
      >
        {pictured ? "Use the illustrated guide" : "Use the catalogue guide"}
      </Button>
    </Card>
  );
}

/** A written exercise's guide: demonstration search, records and steps. */
function WrittenDetail({
  custom,
  prescription,
  headingLevel,
}: {
  custom: CustomExercise;
  prescription?: Exercise;
  headingLevel: 2 | 3;
}) {
  const { settings } = useAccount();
  return (
    <div
      data-slot="exercise-detail"
      data-text=""
      className={detailClass(false, headingLevel)}
      data-feedback-id="guide-written"
      data-feedback-private
      data-feedback-redact
    >
      <div data-slot="exercise-copy" className={copyClass}>
        {/* The Exercises page names it in the eyebrow; the sheet has none. */}
        {headingLevel === 3 && (
          <p className="m-0 flex items-center gap-1.5 text-meta font-semibold text-emphasis">
            <Icon name="info" size={16} />
            {writtenLabel}
          </p>
        )}
        <Button
          className={videoLinkClass}
          render={
            <a
              href={demonstrationSearchUrl(custom.name)}
              target="_blank"
              rel="noreferrer"
            />
          }
        >
          <VideoLinkLabel
            title="Find a demonstration"
            credit="YouTube search"
          />
        </Button>
        <p className={noteClass}>
          Search results open on YouTube. Start light and stop if a movement
          hurts.
        </p>
        <RecordingFacts
          id={custom.id}
          fallback={libraryExercises(settings).find((e) => e.id === custom.id)}
          prescription={prescription}
          headingLevel={headingLevel}
        />
        <GuideText {...custom} headingLevel={headingLevel} />
      </div>
    </div>
  );
}

/**
 * Setup, steps, video and plan details for one exercise, with its picture
 * when it has one.
 */
function ExerciseDetail({
  id,
  prescription,
  headingLevel = 2,
}: {
  id: string;
  /** The prescription being planned or logged, for exercises without a guide. */
  prescription?: Exercise;
  headingLevel?: 2 | 3;
}) {
  const { settings } = useAccount();
  const guide = guideFor(id);
  const custom = guide ? undefined : customExerciseFor(settings, id);
  if (custom)
    return (
      <WrittenDetail
        custom={custom}
        prescription={prescription}
        headingLevel={headingLevel}
      />
    );
  if (!guide)
    return (
      <>
        {prescription && (
          <>
            <p className="m-0 font-semibold">
              {prescriptionText(prescription)}
            </p>
            <p className={guideText}>{recordingNotes(prescription)}</p>
          </>
        )}
        <p className={guideText}>
          Use a familiar movement and a light practice set. Ask a qualified
          trainer for setup and form guidance.
        </p>
      </>
    );
  const image = guideImagePath(guide.id);
  return (
    <div
      data-slot="exercise-detail"
      data-text={image ? undefined : ""}
      className={detailClass(Boolean(image), headingLevel)}
      data-feedback-id={`guide-${id}`}
      data-feedback-private
      data-feedback-redact
    >
      {image && (
        <figure
          data-slot="exercise-illustration"
          className="m-0 grid min-w-0 content-start justify-items-start gap-2"
        >
          <Button
            className="group grid max-w-130 gap-2 rounded-lg text-sm font-semibold text-emphasis no-underline"
            render={<a href={image} target="_blank" rel="noreferrer" />}
          >
            <img
              className="h-auto w-full rounded-lg border border-border bg-white transition-shadow group-hover:shadow-lift"
              src={image}
              alt={guide.illustrationAlt}
              width={1024}
              height={1536}
              loading="lazy"
              decoding="async"
            />
            <span className="group-hover:underline">
              Open illustration at full size ↗
            </span>
          </Button>
          <figcaption className="text-xs text-muted-foreground">
            AI-generated reference. Compare both views with the written cues and
            video demonstration.
          </figcaption>
          <IllustrationReport
            exercise={guide.id}
            revision={guide.revision}
            name={nameFor(settings, id)}
          />
        </figure>
      )}
      <div data-slot="exercise-copy" className={copyClass}>
        <Button
          className={videoLinkClass}
          render={
            <a
              href={`https://www.youtube.com/watch?v=${guide.video}`}
              target="_blank"
              rel="noreferrer"
            />
          }
        >
          <VideoLinkLabel title="Watch tutorial" credit={guide.credit} />
        </Button>
        <p className={noteClass}>
          Tutorial opens on YouTube. Start light and stop if a movement hurts.
        </p>
        <RecordingFacts
          id={id}
          fallback={libraryExercises(settings).find((e) => e.id === id)}
          prescription={prescription}
          headingLevel={headingLevel}
        />
        <GuideText {...guide} headingLevel={headingLevel} />
      </div>
    </div>
  );
}

/**
 * A "How to" button that opens the exercise guide over the current screen.
 * Closing it returns focus to the button and leaves the page state unchanged.
 */
export function ExerciseHelp({
  id: requested,
  prescription,
}: {
  id: string;
  /** The prescription being planned or logged, for exercises without a guide. */
  prescription?: Exercise;
}) {
  const { settings } = useAccount();
  // A custom exercise switched to the catalogue opens the catalogue guide.
  const id = guideExerciseId(settings, requested);
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const listed = Boolean(guideFor(id) ?? customExerciseFor(settings, id));
  const name = listed
    ? nameFor(settings, id)
    : (prescription?.name ?? nameFor(settings, id));
  return (
    <>
      <Button
        ref={opener}
        className="inline-flex min-h-9 flex-none items-center gap-1.5 rounded-full bg-accent px-3 py-1.5 text-meta font-semibold whitespace-nowrap text-accent-foreground transition-colors hover:bg-accent-border"
        aria-label={`How to do ${name}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <Icon name="info" size={16} />
        How to
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <SheetBackdrop />
        <SheetContent
          // The sheet renders outside the screen, so a guide to your own
          // exercise carries its own privacy marks.
          {...(guideFor(id)
            ? {}
            : { "data-feedback-private": true, "data-feedback-redact": true })}
          finalFocus={() => opener.current}
        >
          <SheetHeader>
            <SheetTitle>{name}</SheetTitle>
            <Button
              className={sheetCloseClass}
              aria-label="Close guide"
              onClick={() => setOpen(false)}
            >
              <Icon name="close" />
            </Button>
          </SheetHeader>
          <SheetBody>
            <ExerciseDetail
              id={id}
              prescription={prescription}
              headingLevel={3}
            />
            {/* Catalogue and written exercises have a page in Exercises. */}
            {listed && (
              <Button
                className={textLinkVariants({ kind: "standalone" })}
                render={
                  <Link
                    to="/guides"
                    search={{ exercise: id }}
                    onClick={() => setOpen(false)}
                  />
                }
              >
                Open in Exercises
              </Button>
            )}
          </SheetBody>
        </SheetContent>
      </Dialog>
    </>
  );
}

/** The exercise library, or one exercise when `exercise` is set. */
export function ExercisesScreen({
  exercise: requested,
}: {
  exercise?: string;
}) {
  const { settings } = useAccount();
  // A custom exercise switched to the catalogue opens the catalogue guide,
  // even on a page opened before the switch synced.
  const exercise = requested && guideExerciseId(settings, requested);
  const selected = exercise ? guideFor(exercise) : undefined;
  const custom =
    exercise && !selected ? customExerciseFor(settings, exercise) : undefined;
  if (selected ?? custom) {
    const id = selected?.id ?? custom?.id ?? "";
    // A written exercise's name and id belong to the account, so feedback
    // captures leave the whole page out.
    const own = custom
      ? {
          "data-feedback-private": true,
          "data-feedback-redact": true,
        }
      : {};
    return (
      <Page className="gap-6" {...own}>
        <div className="grid gap-2">
          <Button
            className={backLinkClass}
            render={<Link to="/guides" search={{}} />}
          >
            <Icon name="back" size={16} /> All exercises
          </Button>
          <PageHeader>
            <PageTitle eyebrow={custom ? writtenLabel : undefined}>
              {nameFor(settings, id)}
            </PageTitle>
          </PageHeader>
        </div>
        {custom && <CatalogueLinkOffer id={id} />}
        <ExerciseDetail id={id} />
      </Page>
    );
  }
  const library = libraryExercises(settings);
  const order = [
    ...new Set([
      ...settings.routines.flatMap((routine) =>
        routine.exercises.map((item) => item.id),
      ),
      ...library.map((item) => item.id),
    ]),
  ];
  return (
    <Page data-feedback-private data-feedback-redact>
      <PageHeader>
        <PageTitle ket="default">Exercises</PageTitle>
      </PageHeader>
      <ul
        data-slot="exercise-grid"
        className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-3 p-0 lg:grid-cols-[repeat(auto-fill,minmax(13.75rem,1fr))] lg:gap-4"
      >
        {order.map((id) => {
          const base = library.find((item) => item.id === id);
          if (!base) return null;
          const written = !guideFor(id) && customExerciseFor(settings, id);
          const routines = settings.routines
            .filter((routine) => routine.exercises.some((e) => e.id === id))
            .map((routine) => routine.name);
          return (
            <li key={id} data-slot="exercise-tile" className="flex min-w-0">
              <Button
                className="grid w-full grid-rows-[auto_1fr] overflow-hidden rounded-lg border border-border bg-card wrap-anywhere text-card-foreground no-underline shadow-card transition-[box-shadow,border-color] hover:border-ink hover:shadow-lift hover:ring-3 hover:ring-volt dark:hover:border-volt"
                render={<Link to="/guides" search={{ exercise: id }} />}
              >
                <ExerciseThumb
                  id={id}
                  className="aspect-512/206 w-full rounded-none border-0 border-b [&_img]:object-center"
                />
                <span className="grid content-start gap-2 px-3.5 pt-3 pb-3.5">
                  <strong className="leading-snug font-semibold">
                    {base.name}
                  </strong>
                  <span className="flex flex-wrap gap-1.5">
                    {written && (
                      <Badge variant="accent" className="whitespace-normal">
                        {writtenLabel}
                      </Badge>
                    )}
                    <Badge variant="secondary">
                      {base.mode === "seconds" ? "Timed hold" : "Reps"}
                    </Badge>
                    {base.side && <Badge variant="secondary">Each side</Badge>}
                    {base.mode === "reps" && (
                      <Badge variant="secondary">
                        {loadWording(base, "kg").tag}
                      </Badge>
                    )}
                  </span>
                  <small className="text-meta text-muted-foreground">
                    {routines.length
                      ? `In ${routines.join(", ")}`
                      : "Not in your routines"}
                  </small>
                </span>
              </Button>
            </li>
          );
        })}
      </ul>
    </Page>
  );
}
