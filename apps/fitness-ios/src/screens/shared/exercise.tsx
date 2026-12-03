import Constants from "expo-constants";
import { LoadingImage } from "../../ui/Image";
import { View } from "react-native";
import { loadTag, loadWording } from "@bent/fitness-contracts/domain";
import type { Exercise, Settings } from "@bent/fitness-contracts/domain";
import { customExerciseFor, exerciseNameFor, guideExerciseId } from "@bent/fitness-contracts/custom";
import { guideImagePath, guides, guideThumbPath } from "@bent/fitness-contracts/guides";
import { formatDuration } from "@bent/fitness-contracts/timing";
import { Symbol } from "../../ui/Symbol";
import { cn } from "../../ui/utils";

const origin = String(Constants.expoConfig?.extra?.fitnessOrigin ?? "https://fitness.bent.build").replace(/\/$/, "");

export const guideFor = (id: string) => guides.find((guide) => guide.id === id);
type WithCustom = Pick<Settings, "customExercises"> | null | undefined;
export const nameFor = (id: string, settings?: WithCustom) => exerciseNameFor(settings, id) ?? "Exercise";
/** How exercises an assistant wrote for the account are labelled. */
export const writtenLabel = "Written by your assistant";
/** Whether an exercise has a page in Exercises: a catalogue guide or a written exercise. */
export const isListed = (id: string, settings: WithCustom) => Boolean(guideFor(id) ?? customExerciseFor(settings, id));
/** The exercise's name, or the prescription's name for an exercise outside the library. */
export const titleFor = (id: string, settings: WithCustom, prescription?: Exercise) =>
  isListed(id, settings) ? nameFor(id, settings) : (prescription?.name ?? nameFor(id, settings));
/** The title of the guide How to opens for `id`, following a switch to the catalogue. */
export const helpTitle = (
  id: string,
  settings: Pick<Settings, "customExercises" | "exerciseLinks"> | null | undefined,
  prescription?: Exercise,
) => titleFor(guideExerciseId(settings, id), settings, prescription);

const served = (path: string | undefined) => (path ? `${origin}${path}` : undefined);
/** The full illustration for a guide, served by Fitness and cached on the iPhone, when it has one. */
export const guideImage = (id: string) => served(guideImagePath(id));
/** The middle frames of the illustration, as a small picture, when it has one. */
export const guideThumb = (id: string) => served(guideThumbPath(id));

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
export function recordingNotes(exercise: Exercise) {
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

/** Thumbnail widths in points, each with its width class. */
const thumbWidths = { 64: "w-16", 72: "w-18", 88: "w-22", 104: "w-26" } as const;

/** A small illustration of an exercise, or a dumbbell when it has none. */
export function ExerciseThumb({
  id,
  width = 88,
  className,
}: {
  id: string;
  width?: keyof typeof thumbWidths;
  className?: string;
}) {
  const thumb = guideThumb(id);
  return (
    <View
      className={cn(
        "aspect-[512/206] items-center justify-center overflow-hidden rounded-[10px] bg-card-alt border-continuous",
        thumbWidths[width],
        className,
      )}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {thumb ? (
        <LoadingImage
          source={{ uri: thumb }}
          className="size-full"
          contentFit="cover"
          cachePolicy="memory-disk"
          transition={150}
        />
      ) : (
        <Symbol name="dumbbell" size={Math.round((width * 206) / 1024)} tintColorClassName="accent-chevron" />
      )}
    </View>
  );
}
