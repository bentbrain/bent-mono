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
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { IllustrationReport } from "./illustration-report";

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
export function ExerciseThumb({ id }: { id: string }) {
  const thumb = guideThumbPath(id);
  return thumb ? (
    <span className="exercise-thumb">
      <img
        src={thumb}
        alt=""
        width={512}
        height={206}
        loading="lazy"
        decoding="async"
      />
    </span>
  ) : (
    <span className="exercise-thumb is-empty" aria-hidden="true">
      <Icon name="exercises" size={28} />
    </span>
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
    <div className="fact-list">
      <Heading>How to record it</Heading>
      <p>{recordingNotes(measured)}</p>
      {inPlan.length ? (
        <ul>
          {inPlan.map(({ routine, exercise }) => (
            <li key={routine}>
              <strong>{routine}</strong> · {prescriptionText(exercise)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">
          Not in your routines.{" "}
          {routineAddition(measured.id, sync.storedContract).text}
        </p>
      )}
      <p className="previous">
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
      <Heading>Set up</Heading>
      <p>{setup}</p>
      <Heading>Move</Heading>
      <ol className="steps">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <Heading>Watch for</Heading>
      <p>{avoid}</p>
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
    <div className="catalogue-link card">
      <h2>
        {pictured
          ? "A guide with pictures is available"
          : "A catalogue guide is available"}
      </h2>
      <p>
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
    </div>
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
      className="exercise-detail is-text"
      data-feedback-id="guide-written"
      data-feedback-private
      data-feedback-redact
    >
      <div className="exercise-copy">
        {/* The Exercises page names it in the eyebrow; the sheet has none. */}
        {headingLevel === 3 && (
          <p className="written-by">
            <Icon name="info" size={16} />
            {writtenLabel}
          </p>
        )}
        <Button
          className="video-link"
          render={
            <a
              href={demonstrationSearchUrl(custom.name)}
              target="_blank"
              rel="noreferrer"
            />
          }
        >
          <Icon name="play" size={16} />
          <span className="video-link-label">
            <span className="video-link-title">
              Find a demonstration<span className="visually-hidden"> · </span>
              <span aria-hidden>{"\u00a0↗"}</span>
            </span>
            <span className="video-link-credit">YouTube search</span>
          </span>
        </Button>
        <p className="muted">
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
            <p className="prescription">{prescriptionText(prescription)}</p>
            <p>{recordingNotes(prescription)}</p>
          </>
        )}
        <p>
          Use a familiar movement and a light practice set. Ask a qualified
          trainer for setup and form guidance.
        </p>
      </>
    );
  const image = guideImagePath(guide.id);
  return (
    <div
      className={image ? "exercise-detail" : "exercise-detail is-text"}
      data-feedback-id={`guide-${id}`}
      data-feedback-private
      data-feedback-redact
    >
      {image && (
        <figure className="exercise-illustration">
          <Button render={<a href={image} target="_blank" rel="noreferrer" />}>
            <img
              src={image}
              alt={guide.illustrationAlt}
              width={1024}
              height={1536}
              loading="lazy"
              decoding="async"
            />
            <span>Open illustration at full size ↗</span>
          </Button>
          <figcaption>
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
      <div className="exercise-copy">
        <Button
          className="video-link"
          render={
            <a
              href={`https://www.youtube.com/watch?v=${guide.video}`}
              target="_blank"
              rel="noreferrer"
            />
          }
        >
          <Icon name="play" size={16} />
          <span className="video-link-label">
            <span className="video-link-title">
              Watch tutorial<span className="visually-hidden"> · </span>
              <span aria-hidden>{"\u00a0↗"}</span>
            </span>
            <span className="video-link-credit">{guide.credit}</span>
          </span>
        </Button>
        <p className="muted">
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
        className="help-button"
        aria-label={`How to do ${name}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <Icon name="info" size={16} />
        How to
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogBackdrop className="sheet-backdrop" />
        <DialogContent
          className="sheet"
          // The sheet renders outside the screen, so a guide to your own
          // exercise carries its own privacy marks.
          {...(guideFor(id)
            ? {}
            : { "data-feedback-private": true, "data-feedback-redact": true })}
          finalFocus={() => opener.current}
        >
          <div className="sheet-body">
            <div className="sheet-head">
              <DialogTitle>{name}</DialogTitle>
              <Button
                className="icon-button"
                aria-label="Close guide"
                onClick={() => setOpen(false)}
              >
                <Icon name="close" />
              </Button>
            </div>
            <ExerciseDetail
              id={id}
              prescription={prescription}
              headingLevel={3}
            />
            {/* Catalogue and written exercises have a page in Exercises. */}
            {listed && (
              <Button
                className="text-link"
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
          </div>
        </DialogContent>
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
      <section className="exercise-page" {...own}>
        <Button
          className="back-link"
          render={<Link to="/guides" search={{}} />}
        >
          <Icon name="back" size={16} /> All exercises
        </Button>
        <p className="eyebrow">{custom ? writtenLabel : "Exercise guide"}</p>
        <h1>{nameFor(settings, id)}</h1>
        {custom && <CatalogueLinkOffer id={id} />}
        <ExerciseDetail id={id} />
      </section>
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
    <section data-feedback-private data-feedback-redact>
      <header className="page-head">
        <p className="eyebrow">Learn the movements</p>
        <h1>Exercises</h1>
        <p className="lede">
          Read the setup, practise with a light weight, then watch a
          demonstration. Illustrated guides show the movement from two angles.
        </p>
      </header>
      <ul className="exercise-grid">
        {order.map((id) => {
          const base = library.find((item) => item.id === id);
          if (!base) return null;
          const written = !guideFor(id) && customExerciseFor(settings, id);
          const routines = settings.routines
            .filter((routine) => routine.exercises.some((e) => e.id === id))
            .map((routine) => routine.name);
          return (
            <li key={id}>
              <Button
                className="exercise-tile"
                render={<Link to="/guides" search={{ exercise: id }} />}
              >
                <ExerciseThumb id={id} />
                <span className="tile-text">
                  <strong>{base.name}</strong>
                  <span className="chips">
                    {written && (
                      <span className="chip is-written">{writtenLabel}</span>
                    )}
                    <span className="chip">
                      {base.mode === "seconds" ? "Timed hold" : "Reps"}
                    </span>
                    {base.side && <span className="chip">Each side</span>}
                    {base.mode === "reps" && (
                      <span className="chip">
                        {loadWording(base, "kg").tag}
                      </span>
                    )}
                  </span>
                  <small>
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
    </section>
  );
}
