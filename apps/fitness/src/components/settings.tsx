import { useEffect, useRef, useState } from "react";
import { Link, useBlocker } from "@tanstack/react-router";
import { Button, buttonVariants } from "@bent/ui/sdk/button";
import {
  addDays,
  displayLoad,
  formatShortDate,
  mondayOf,
  scheduled,
  exercises,
  isNutrient,
  nutrientInfo,
  nutrients,
  settingsId,
  settingsSchema,
  toKg,
  withNutrient,
} from "@bent/fitness-contracts/domain";
import {
  runCopy,
  runningContract,
  runTimeline,
  speaksOnWatch,
  watchSpeechContract,
} from "@bent/fitness-contracts/running";
import { RunTimelineBar } from "./run-plan";
import { planningProfile } from "@bent/fitness-contracts/proposal";
import { storedExercises } from "@bent/fitness-contracts";
import { libraryExercises } from "@bent/fitness-contracts/custom";
import type { Nutrient, Settings } from "@bent/fitness-contracts/domain";
import { z } from "zod";
import type { Sync } from "../sync";
import {
  Checkbox,
  selectContentClass,
  selectItemClass,
  selectTriggerClass,
} from "@bent/ui/sdk/field";
import { cn } from "@bent/ui/utils";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { FileInput, FileInputTrigger } from "@ui-sdk/react/file-input";
import { ChoiceField, download, Hidden, TextField } from "./fields";
import { deletePhoto, listPhotos, uploadPhoto } from "../server/photos";
import { useAccount } from "./account-context";
import { ConfirmButton, confirmLeave } from "./confirm";
import { Disclosure } from "@bent/ui/sdk/disclosure";
import { flushSync } from "react-dom";
import { cardVariants } from "./ui/card";
import { ItemGroup } from "./ui/item";
import { Page } from "./ui/page";
import { Ket } from "./ket";

/** A settings card. `className` sets its layout. */
const cardClass = (className?: string) =>
  cn(cardVariants(), "mb-4 p-[18px] sm:p-[18px]", className);
/** Fields side by side, as many as fit at 220px or wider. */
const fieldGrid = "grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3.5";
/** A group's heading in the settings form. */
const sectionLabel =
  "mt-6 mb-2.5 text-base/[1.3] font-bold tracking-[-0.01em] text-foreground";
const paragraph = "mt-0 mb-4";
/** An outline button that adds a row to the form. */
const addButton = "mt-2 mb-5";

/** The photo types Fitness stores. */
const photoTypes = ["image/jpeg", "image/png", "image/webp"];
function formatDumbbells(values: number[], units: Settings["units"]) {
  return values.map((value) => displayLoad(value, units)).join(", ");
}
function parseDumbbells(text: string, units: Settings["units"]) {
  const parts = text
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const values = parts.map((part) => toKg(Number(part), units));
  if (
    values.some((value) => !Number.isFinite(value) || value <= 0 || value > 200)
  )
    return {
      error: `Enter dumbbell sizes as positive numbers separated by commas, for example 5, 7.5, 10. Each size can be up to ${Math.floor(displayLoad(200, units))} ${units}.`,
    };
  if (values.length > 60) return { error: "Enter up to 60 dumbbell sizes." };
  return { values: [...new Set(values)].sort((a, b) => a - b) };
}
const fieldHelp: Partial<Record<string, { id: string; text: string }>> = {
  goal: { id: "goal", text: "Goal: enter up to 160 characters." },
  timezone: {
    id: "timezone",
    text: "Timezone: choose a timezone such as Australia/Brisbane.",
  },
  age: {
    id: "age",
    text: "Age: enter a whole number from 16 to 120, or leave it empty.",
  },
  heightCm: {
    id: "height",
    text: "Height: enter 80 to 250 cm, or leave it empty.",
  },
  calories: {
    id: "calories",
    text: "Daily calorie trial: enter a whole number from 800 to 10000 kcal.",
  },
  protein: {
    id: "protein",
    text: "Daily protein target: enter 20 to 400 g.",
  },
  startDate: { id: "start-date", text: "Plan start date: choose a date." },
  introductionWeeks: {
    id: "introduction",
    text: "Introduction: enter a whole number of weeks from 0 to 8.",
  },
};
const exerciseHelp: Partial<Record<string, { id: string; text: string }>> = {
  sets: { id: "sets", text: "enter 1 to 8 sets." },
  min: { id: "min", text: "enter a minimum from 1 to 600." },
  max: { id: "max", text: "enter a maximum from 1 to 600." },
  rest: { id: "rest", text: "enter 15 to 600 seconds of rest." },
};
/** Turns a settings validation issue into a sentence and the field to fix. */
function describeIssue(
  issue: z.core.$ZodIssue | undefined,
  draft: Settings,
): { text: string; id?: string } {
  const [field, index, part, exerciseIndex, exerciseField] = issue?.path ?? [];
  if (field === "routines" && typeof index === "number") {
    const routine = draft.routines[index];
    const name = routine?.name.trim() || `Routine ${index + 1}`;
    if (part === "name")
      return {
        id: `routine-${index}`,
        text: `${name}: enter a routine name of up to 160 characters.`,
      };
    if (part === "exercises" && typeof exerciseIndex === "number") {
      const exercise = routine?.exercises[exerciseIndex];
      const help =
        typeof exerciseField === "string"
          ? exerciseHelp[exerciseField]
          : undefined;
      return {
        id: `${help?.id ?? "min"}-${index}-${exerciseIndex}`,
        text: `${name}, ${exercise?.name ?? `exercise ${exerciseIndex + 1}`}: ${help?.text ?? "use a minimum above 0 that is no larger than the maximum."}`,
      };
    }
    return { text: `${name}: keep 1 to 15 exercises.` };
  }
  if (field === "routines") return { text: "Keep 1 to 8 routines." };
  if (field === "nutrients" && isNutrient(index)) {
    const { label, target } = nutrientInfo[index];
    return {
      id: `${index}-target`,
      text: `Daily ${label.toLowerCase()} target: enter ${target.min} to ${target.max} g, or leave it empty.`,
    };
  }
  if (field === "equipment" && index === undefined)
    return { text: "Keep up to 40 equipment items." };
  if (field === "equipment" && typeof index === "number")
    return {
      id: `equipment-${index}`,
      text: "Equipment: enter a name of up to 160 characters and notes of up to 500.",
    };
  const help = typeof field === "string" ? fieldHelp[field] : undefined;
  return help ?? { text: "Check the highlighted settings and try again." };
}
const dayTypes = [
  { value: "strength", label: "Strength" },
  { value: "run", label: "Run" },
  { value: "rest", label: "Rest" },
];

export function SettingsEditor({
  section,
  settings,
  revision,
  sync,
}: {
  /** Account settings, or the repeating week and routines. */
  section: "profile" | "plan";
  settings: Settings;
  revision: number;
  sync: Sync;
}) {
  const [draft, setDraft] = useState(settings),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [photos, setPhotos] = useState<Awaited<ReturnType<typeof listPhotos>>>(
    [],
  );
  const [uploading, setUploading] = useState(false);

  /** Uploads one chosen photo to the account's private photos. */
  async function upload(file: File) {
    setUploading(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const digest = new Uint8Array(
        await crypto.subtle.digest("SHA-256", bytes),
      );
      digest[6] = ((digest[6] ?? 0) & 15) | 64;
      digest[8] = ((digest[8] ?? 0) & 63) | 128;
      const hex = Array.from(digest.slice(0, 16), (b) =>
        b.toString(16).padStart(2, "0"),
      ).join("");
      const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
      let binary = "";
      for (const b of bytes) binary += String.fromCharCode(b);
      const type = file.type;
      if (
        type !== "image/jpeg" &&
        type !== "image/png" &&
        type !== "image/webp"
      )
        throw new Error("Choose a JPEG, PNG or WebP photo.");
      await uploadPhoto({
        data: {
          id,
          name: file.name,
          type,
          base64: btoa(binary),
        },
      });
      setPhotos(await listPhotos());
      setError("");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Upload failed. Choose the photo again to retry.",
      );
    } finally {
      setUploading(false);
    }
  }
  const [originRevision, setOriginRevision] = useState(revision);
  const [savedDraft, setSavedDraft] = useState(settings);
  const [dumbbellText, setDumbbellText] = useState(() =>
    formatDumbbells(settings.dumbbellsKg, settings.units),
  );
  const [dumbbellError, setDumbbellError] = useState("");
  const [errorField, setErrorField] = useState<string>();
  const [openRoutines, setOpenRoutines] = useState<string[]>([]);
  const form = useRef<HTMLFormElement>(null);
  const [exporting, setExporting] = useState(false);
  const summary = useRef<HTMLDivElement>(null);
  // Exercises a newer records contract added wait until Fitness stores it.
  const library = storedExercises(libraryExercises(draft), sync.storedContract);
  const dirty =
    JSON.stringify(draft) !== JSON.stringify(savedDraft) ||
    dumbbellText !== formatDumbbells(savedDraft.dumbbellsKg, savedDraft.units);
  useBlocker({
    shouldBlockFn: ({ action }) =>
      dirty &&
      !confirmLeave("Leave Settings and discard your unsaved changes?", action),
    enableBeforeUnload: dirty,
  });
  function showError(message: string, field?: string) {
    setError(message);
    setErrorField(field);
    requestAnimationFrame(() => summary.current?.focus());
  }
  function goToField(id: string) {
    // A routine's fields are named after it, like routine-0 or sets-0-2.
    const index = /^(?:routine|sets|min|max|rest)-(\d+)/.exec(id)?.[1];
    const routine = index === undefined ? undefined : draft.routines[+index];
    if (routine && !openRoutines.includes(routine.id))
      flushSync(() => setOpenRoutines((ids) => [...ids, routine.id]));
    document.getElementById(id)?.focus();
  }
  /** Saves the draft, or shows and returns why it can't be saved. */
  function save(): string | undefined {
    const dumbbells = parseDumbbells(dumbbellText, draft.units);
    if (!dumbbells.values) {
      setDumbbellError(dumbbells.error);
      showError(dumbbells.error, "dumbbells");
      return dumbbells.error;
    }
    setDumbbellError("");
    const result = settingsSchema.safeParse({
      ...draft,
      dumbbellsKg: dumbbells.values,
    });
    if (!result.success) {
      const issue = describeIssue(result.error.issues[0], draft);
      showError(issue.text, issue.id);
      return issue.text;
    }
    if (sync.put(result.data, settingsId, originRevision)) {
      setOriginRevision(originRevision + 1);
      setDraft(result.data);
      setSavedDraft(result.data);
      setDumbbellText(
        formatDumbbells(result.data.dumbbellsKg, result.data.units),
      );
      setNotice("Settings queued for saving.");
      setError("");
      return;
    }
    const problem =
      "Settings changed on another device or need attention. Check the message at the top of the page.";
    showError(problem);
    return problem;
  }
  useEffect(() => {
    void listPhotos()
      .then(setPhotos)
      .catch(() =>
        setError("Equipment photos could not load. Retry when connected."),
      );
  }, []);
  function update(patch: Partial<Settings>) {
    setDraft((current) => ({ ...current, ...patch }));
    setNotice("Unsaved settings");
  }
  function track(nutrient: Nutrient, target: number | null | false) {
    setDraft((current) => withNutrient(current, nutrient, target));
    setNotice("Unsaved settings");
  }
  return (
    <Page className="block" data-feedback-redact data-feedback-private>
      {section === "plan" ? (
        <header data-slot="page-head" className="mt-1 mb-5">
          <h1 className="mt-0 mb-1">Repeating week</h1>
          <p className="m-0 max-w-[62ch] wrap-anywhere text-muted-foreground">
            Strength days take turns through your routines in calendar order,
            counted from the plan start date. A missed day keeps its routine, so
            the next strength day still moves on to the next routine. To catch
            up, open the missed day in Your week and choose Do this workout
            today. Changing the start date can change which routine falls on
            each future day. Recorded workouts keep their results.
          </p>
        </header>
      ) : (
        <header data-slot="page-head" className="mt-1 mb-5">
          <div
            data-slot="page-title"
            className="inline-flex items-center gap-2.5"
          >
            <Ket motion continuous size={48} />
            <h1 className="m-0">Settings</h1>
          </div>
          <ItemGroup className="mt-4 mb-2">
            <li>
              <Button
                className="flex min-h-15 items-center justify-between rounded-[calc(var(--radius-lg)-1px)] px-4 py-3 font-[650] text-foreground no-underline hover:bg-muted focus-visible:-outline-offset-3"
                render={<Link to="/schedule" search={{}} />}
              >
                <span>
                  Repeating week and routines
                  <small className="block font-normal">
                    Training days, rotation, sets and rest
                  </small>
                </span>
                <span aria-hidden>→</span>
              </Button>
            </li>
          </ItemGroup>
        </header>
      )}
      <form
        ref={form}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        {section === "profile" ? (
          <>
            <div className={cardClass(fieldGrid)}>
              <TextField
                label="Goal"
                id="goal"
                value={draft.goal}
                onValueChange={(value) => update({ goal: value })}
                maxLength={160}
                required
              />
              <TextField
                label="Timezone"
                id="timezone"
                accepts={(value) =>
                  settingsSchema.shape.timezone.safeParse(value).success
                }
                value={draft.timezone}
                onValueChange={(value) => update({ timezone: value })}
                required
                list="timezones"
              />
              <datalist id="timezones">
                {[
                  "Australia/Brisbane",
                  "Australia/Sydney",
                  "Europe/London",
                  "America/New_York",
                  "UTC",
                ].map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </datalist>
              <TextField
                label="Age · optional"
                id="age"
                type="number"
                min={16}
                max={120}
                value={draft.age ?? ""}
                onValueChange={(value) =>
                  update({
                    age: value ? Number(value) : null,
                  })
                }
              />
              <TextField
                label="Height · cm, optional"
                id="height"
                type="number"
                min={80}
                max={250}
                value={draft.heightCm ?? ""}
                onValueChange={(value) =>
                  update({
                    heightCm: value ? Number(value) : null,
                  })
                }
              />
              <ChoiceField
                label="Display units"
                items={[
                  { value: "kg", label: "Kilograms" },
                  { value: "lb", label: "Pounds" },
                ]}
                value={draft.units}
                onValueChange={(value) => {
                  const units = value === "lb" ? "lb" : "kg";
                  const parsed = parseDumbbells(dumbbellText, draft.units);
                  if (parsed.values)
                    setDumbbellText(formatDumbbells(parsed.values, units));
                  update({ units });
                }}
              />
              <TextField
                label="Daily calorie trial · kcal"
                id="calories"
                required
                type="number"
                min={800}
                max={10000}
                value={draft.calories}
                onValueChange={(value) => update({ calories: Number(value) })}
              />
              <TextField
                label="Daily protein target · g"
                id="protein"
                required
                type="number"
                min={20}
                max={400}
                value={draft.protein}
                onValueChange={(value) => update({ protein: Number(value) })}
              />
            </div>
            <h2 className={sectionLabel}>Nutrients</h2>
            <p className={paragraph}>
              Track carbs, fat or fibre alongside calories and protein. Targets
              are optional.
            </p>
            <div className={cardClass(fieldGrid)}>
              {nutrients.map((nutrient) => {
                const { label, target } = nutrientInfo[nutrient];
                const setting = draft.nutrients?.[nutrient];
                return (
                  <div className="grid content-start gap-1.5" key={nutrient}>
                    <Checkbox
                      label={`Track ${label.toLowerCase()}`}
                      checked={Boolean(setting)}
                      onCheckedChange={(checked) =>
                        track(
                          nutrient,
                          checked ? (setting?.target ?? null) : false,
                        )
                      }
                    />
                    {setting && (
                      <TextField
                        label={`Daily ${label.toLowerCase()} target · g, optional`}
                        id={`${nutrient}-target`}
                        type="number"
                        inputMode="decimal"
                        min={target.min}
                        max={target.max}
                        step="any"
                        value={setting.target ?? ""}
                        onValueChange={(value) =>
                          track(nutrient, value === "" ? null : Number(value))
                        }
                      />
                    )}
                  </div>
                );
              })}
            </div>
            <h2 className={sectionLabel}>Planning profile</h2>
            {planningProfile(draft).length > 0 && (
              <dl className={cardClass("mt-0 mb-2 grid gap-2.5")}>
                {planningProfile(draft).map((row) => (
                  <div key={row.label}>
                    <dt className="text-[0.8125rem] text-muted-foreground">
                      {row.label}
                    </dt>
                    <dd className="m-0 font-semibold">{row.value}</dd>
                  </div>
                ))}
              </dl>
            )}
            <p className="mt-0 mb-[1em] text-[0.8125rem] text-muted-foreground">
              {planningProfile(draft).length > 0
                ? "Your assistant keeps this up to date when it plans your training with you."
                : "Your assistant fills this in when it plans your training with you."}
            </p>
            <h2 className={sectionLabel}>Your equipment</h2>
            <p className={paragraph}>
              Add only the sizes you have checked. A dumbbell weight in a
              workout is for one dumbbell.
            </p>
            <div className="mb-4 grid gap-1.5">
              <TextField
                label={`Dumbbell sizes · ${draft.units}, comma separated`}
                id="dumbbells"
                accepts={(value) =>
                  Boolean(parseDumbbells(value, draft.units).values)
                }
                value={dumbbellText}
                inputMode="decimal"
                aria-invalid={Boolean(dumbbellError)}
                aria-describedby={dumbbellError ? "dumbbell-error" : undefined}
                onValueChange={(value) => {
                  setDumbbellText(value);
                  setDumbbellError("");
                  setNotice("Unsaved settings");
                }}
              />
              {dumbbellError && (
                <p
                  className="col-span-full m-0 text-[0.8125rem] font-[550] text-missed-soft-foreground"
                  role="alert"
                  id="dumbbell-error"
                >
                  {dumbbellError}
                </p>
              )}
            </div>
            {draft.equipment.map((item, i) => (
              <div className={cardClass("grid gap-2.5")} key={item.id}>
                <TextField
                  label="Equipment"
                  context={`equipment ${i + 1}`}
                  id={`equipment-${i}`}
                  maxLength={160}
                  keepFilled
                  value={item.name}
                  onValueChange={(value) =>
                    update({
                      equipment: draft.equipment.map((v, j) =>
                        j === i ? { ...v, name: value } : v,
                      ),
                    })
                  }
                />
                <TextField
                  label="Notes and confirmed sizes"
                  context={`equipment ${i + 1}`}
                  id={`equipment-notes-${i}`}
                  value={item.notes}
                  maxLength={500}
                  onValueChange={(value) =>
                    update({
                      equipment: draft.equipment.map((v, j) =>
                        j === i ? { ...v, notes: value } : v,
                      ),
                    })
                  }
                />
                <ConfirmButton
                  appearance="ghost"
                  question={{
                    title: "Remove equipment?",
                    description: `Remove ${item.name} from your equipment?`,
                    confirm: "Remove",
                  }}
                  // Its place tells items that share a name apart.
                  agentConfirm={`Removes item ${i + 1} of your equipment list, ${item.name}`}
                  target={`${i}:${JSON.stringify(item)}`}
                  onConfirm={() =>
                    update({
                      equipment: draft.equipment.filter((_, j) => i !== j),
                    })
                  }
                >
                  Remove equipment<Hidden>{`equipment ${i + 1}`}</Hidden>
                </ConfirmButton>
              </div>
            ))}
            <Button
              appearance="outline"
              className={addButton}
              onClick={() =>
                update({
                  equipment: [
                    ...draft.equipment,
                    {
                      id: crypto.randomUUID(),
                      name: "New equipment",
                      notes: "",
                    },
                  ],
                })
              }
            >
              Add equipment
            </Button>
          </>
        ) : (
          <>
            <div className={cardClass(fieldGrid)}>
              <TextField
                label="Plan start date"
                id="start-date"
                keepFilled
                type="date"
                value={draft.startDate}
                onValueChange={(value) => update({ startDate: value })}
              />
              <TextField
                label="Introduction · weeks at 2 sets"
                id="introduction"
                required
                type="number"
                min={0}
                max={8}
                value={draft.introductionWeeks}
                onValueChange={(value) =>
                  update({ introductionWeeks: Number(value) })
                }
              />
            </div>
            <h2 className={sectionLabel}>Days</h2>
            {sync.storedContract >= runningContract && (
              <p className={paragraph}>{runCopy.stepsHelp}</p>
            )}
            <div className="mb-4 grid gap-1.5 rounded-lg border border-border bg-card p-3.5 shadow-card min-[900px]:grid-cols-7">
              {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d, i) => (
                <ChoiceField
                  key={d}
                  className="grid-cols-[56px_minmax(0,1fr)] items-center min-[900px]:grid-cols-1 [&>label]:text-[0.75rem]/[1.4] [&>label]:tracking-[0.04em] [&>label]:text-muted-foreground [&>label]:uppercase min-[900px]:[&>label]:text-center"
                  segmentsClassName="min-[900px]:flex-col [&_.bent-segment]:px-1 [&_.bent-segment]:py-2 [&_.bent-segment]:text-[0.875rem] [&_.bent-segment]:whitespace-nowrap min-[900px]:[&_.bent-segment]:flex-none"
                  label={d}
                  items={dayTypes}
                  value={draft.schedule[i]}
                  onValueChange={(value) => {
                    if (
                      value === "run" ||
                      value === "rest" ||
                      value === "strength"
                    )
                      update({
                        schedule: draft.schedule.map((s, j) =>
                          i === j ? value : s,
                        ),
                      });
                  }}
                />
              ))}
            </div>
            {sync.storedContract >= watchSpeechContract && (
              <>
                <h2 className={sectionLabel}>{runCopy.cues}</h2>
                <div className={cardClass("grid gap-2")}>
                  <Checkbox
                    label={runCopy.watchSpeech}
                    checked={speaksOnWatch(draft)}
                    onCheckedChange={(checked) =>
                      update({ watchSpeech: checked })
                    }
                  />
                  <p className="m-0 text-meta text-muted-foreground">
                    {runCopy.watchSpeechHelp}
                  </p>
                </div>
              </>
            )}
            <RotationPreview draft={draft} />
            <h2 className={sectionLabel}>Routines</h2>
            <p className={paragraph}>
              Changes apply to new workouts. Sessions already started keep their
              exercise list and targets.
            </p>
            {draft.routines.map((routine, ri) => {
              const where = `${routine.name.trim() || `Routine ${ri + 1}`}, routine ${ri + 1}`;
              function changeRoutine(next: typeof routine) {
                update({
                  routines: draft.routines.map((r, i) => (i === ri ? next : r)),
                });
              }
              return (
                // The wrapper carries the hook: UI SDK names the disclosure's own slot.
                <div data-slot="routine-editor" key={routine.id}>
                  <Disclosure
                    className={cardClass(
                      "block px-4 py-0 sm:px-4 sm:py-0 [&>.bent-disclosure-trigger]:py-3.5 [&>.bent-disclosure-trigger]:wrap-anywhere [&>.bent-disclosure-trigger[data-open]]:mb-2 [&>.bent-disclosure-trigger[data-open]]:border-b [&>.bent-disclosure-trigger[data-open]]:border-border",
                    )}
                    open={openRoutines.includes(routine.id)}
                    onOpenChange={(open) =>
                      setOpenRoutines((ids) =>
                        open
                          ? [...ids, routine.id]
                          : ids.filter((id) => id !== routine.id),
                      )
                    }
                    summary={`${routine.name} · ${routine.exercises.length} exercises`}
                  >
                    <TextField
                      label="Routine name"
                      context={`routine ${ri + 1}`}
                      id={`routine-${ri}`}
                      maxLength={160}
                      keepFilled
                      value={routine.name}
                      onValueChange={(value) =>
                        changeRoutine({ ...routine, name: value })
                      }
                    />
                    {routine.exercises.map((ex, ei) => {
                      const at = `${ei + 1}. ${ex.name}, ${where}`;
                      function change(patch: Partial<typeof ex>) {
                        changeRoutine({
                          ...routine,
                          exercises: routine.exercises.map((v, j) =>
                            j === ei ? { ...v, ...patch } : v,
                          ),
                        });
                      }
                      return (
                        <fieldset
                          className="mb-3 grid gap-2.5 rounded-md border border-border bg-card p-3.5"
                          key={`${ex.id}:${ei}`}
                        >
                          <legend className="px-1.5 font-bold">
                            {ei + 1}. {ex.name}
                          </legend>
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              appearance="ghost"
                              disabled={ei === 0}
                              onClick={() => {
                                const next = [...routine.exercises];
                                const before = next[ei - 1];
                                if (before) {
                                  next[ei - 1] = ex;
                                  next[ei] = before;
                                  changeRoutine({
                                    ...routine,
                                    exercises: next,
                                  });
                                }
                              }}
                            >
                              Move up
                              <Hidden>{at}</Hidden>
                            </Button>
                            <Button
                              appearance="ghost"
                              disabled={ei === routine.exercises.length - 1}
                              onClick={() => {
                                const next = [...routine.exercises];
                                const after = next[ei + 1];
                                if (after) {
                                  next[ei + 1] = ex;
                                  next[ei] = after;
                                  changeRoutine({
                                    ...routine,
                                    exercises: next,
                                  });
                                }
                              }}
                            >
                              Move down
                              <Hidden>{at}</Hidden>
                            </Button>
                          </div>
                          <div className="grid grid-cols-[repeat(auto-fit,minmax(110px,1fr))] gap-2">
                            <TextField
                              label="Sets"
                              context={at}
                              id={`sets-${ri}-${ei}`}
                              required
                              type="number"
                              min={1}
                              max={8}
                              value={ex.sets}
                              onValueChange={(value) =>
                                change({ sets: Number(value) })
                              }
                            />
                            <TextField
                              label="Minimum"
                              context={at}
                              id={`min-${ri}-${ei}`}
                              required
                              type="number"
                              // Reps are whole numbers from 1; timed sets take
                              // any positive number of seconds, as the plan
                              // checks and the iPhone app allow.
                              min={ex.mode === "reps" ? 1 : undefined}
                              step={ex.mode === "reps" ? 1 : "any"}
                              max={600}
                              value={ex.min}
                              onValueChange={(value) =>
                                change({ min: Number(value) })
                              }
                            />
                            <TextField
                              label="Maximum"
                              context={at}
                              id={`max-${ri}-${ei}`}
                              required
                              type="number"
                              // Reps are whole numbers from 1; timed sets take
                              // any positive number of seconds, as the plan
                              // checks and the iPhone app allow.
                              min={ex.mode === "reps" ? 1 : undefined}
                              step={ex.mode === "reps" ? 1 : "any"}
                              max={600}
                              value={ex.max}
                              onValueChange={(value) =>
                                change({ max: Number(value) })
                              }
                            />
                            <TextField
                              label="Rest · seconds"
                              context={at}
                              id={`rest-${ri}-${ei}`}
                              required
                              type="number"
                              min={15}
                              max={600}
                              value={ex.rest}
                              onValueChange={(value) =>
                                change({ rest: Number(value) })
                              }
                            />
                          </div>
                          <ChoiceField
                            label="Measure"
                            context={at}
                            items={[
                              { value: "reps", label: "Reps" },
                              { value: "seconds", label: "Seconds" },
                            ]}
                            value={ex.mode}
                            onValueChange={(value) =>
                              change({
                                mode: value === "seconds" ? "seconds" : "reps",
                              })
                            }
                          />
                          <Checkbox
                            label={
                              <>
                                Log both sides<Hidden>{at}</Hidden>
                              </>
                            }
                            checked={ex.side}
                            onCheckedChange={(side) => change({ side })}
                          />
                          <ConfirmButton
                            appearance="ghost"
                            question={{
                              title: "Remove exercise?",
                              description: `Remove ${ex.name} from this routine?`,
                              confirm: "Remove",
                            }}
                            // Places first, so a long or shared name can't hide them.
                            agentConfirm={`Removes exercise ${ei + 1} of routine ${ri + 1}, ${ex.name}`}
                            target={`${routine.id}:${ei}:${ex.id}`}
                            onConfirm={() =>
                              changeRoutine({
                                ...routine,
                                exercises: routine.exercises.filter(
                                  (_, i) => i !== ei,
                                ),
                              })
                            }
                          >
                            Remove exercise<Hidden>{at}</Hidden>
                          </ConfirmButton>
                        </fieldset>
                      );
                    })}
                    <Menu
                      onAction={(value) => {
                        const ex = library.find((v) => v.id === value);
                        if (
                          ex &&
                          !routine.exercises.some((item) => item.id === ex.id)
                        )
                          changeRoutine({
                            ...routine,
                            exercises: [...routine.exercises, { ...ex }],
                          });
                      }}
                    >
                      <MenuTrigger className={selectTriggerClass}>
                        Add an exercise<Hidden>{where}</Hidden>
                      </MenuTrigger>
                      <MenuContent
                        className={selectContentClass}
                        data-feedback-private
                        data-feedback-redact
                      >
                        {library.map((ex) => {
                          const added = routine.exercises.some(
                            (item) => item.id === ex.id,
                          );
                          return (
                            <MenuItem
                              key={ex.id}
                              value={ex.id}
                              disabled={added}
                              className={selectItemClass}
                            >
                              {added
                                ? `${ex.name} · already in this routine`
                                : ex.name}
                            </MenuItem>
                          );
                        })}
                      </MenuContent>
                    </Menu>
                    <ConfirmButton
                      appearance="ghost"
                      question={{
                        title: "Remove routine?",
                        description: `Remove ${routine.name}? Recorded workouts keep their original exercises.`,
                        confirm: "Remove",
                      }}
                      agentConfirm={`Removes routine ${ri + 1}, ${routine.name}`}
                      target={`${routine.id}:${JSON.stringify(routine)}`}
                      onConfirm={() =>
                        update({
                          routines: draft.routines.filter((_, i) => i !== ri),
                        })
                      }
                    >
                      Remove routine<Hidden>{where}</Hidden>
                    </ConfirmButton>
                  </Disclosure>
                </div>
              );
            })}
            <Button
              appearance="outline"
              className={addButton}
              onClick={() =>
                update({
                  routines: [
                    ...draft.routines,
                    {
                      id: crypto.randomUUID(),
                      name: "New routine",
                      exercises: exercises.slice(0, 1).map((e) => ({ ...e })),
                    },
                  ],
                })
              }
            >
              Add routine
            </Button>
          </>
        )}
        <div
          data-slot="save-settings"
          className="sticky bottom-[calc(var(--tabbar)+env(safe-area-inset-bottom)+8px)] z-10 mt-4 mb-5 grid gap-1.5 rounded-lg border border-border bg-card/94 p-3 shadow-lift backdrop-blur-md min-[900px]:bottom-[calc(var(--tabbar)+env(safe-area-inset-bottom)+16px)]"
        >
          <Button
            type="submit"
            appearance="primary"
            onClick={(event, details) => {
              // People submit the form, so the browser checks its fields
              // first. An agent's press saves here and fails with the reason.
              if (details.source !== "agent") return;
              event.preventDefault();
              const invalid =
                form.current?.querySelector<HTMLInputElement>("input:invalid");
              if (invalid) {
                const label = invalid.labels?.[0]?.textContent ?? "A setting";
                throw new Error(`${label}: ${invalid.validationMessage}`);
              }
              const problem = save();
              if (problem) throw new Error(problem);
            }}
          >
            Save settings
          </Button>
          <span
            className="text-[0.8125rem] text-muted-foreground empty:-mt-1.5"
            role="status"
          >
            {notice === "Settings queued for saving."
              ? sync.error
                ? "Settings need attention. See the save error above."
                : sync.pending || sync.saving
                  ? "Settings pending sync."
                  : "Settings saved."
              : notice}
          </span>
          <div
            data-slot="settings-error"
            className="empty:hidden"
            ref={summary}
            tabIndex={-1}
            role={error ? "alert" : undefined}
          >
            {error && (
              <p className="mt-0 mb-1 font-semibold text-missed-soft-foreground">
                {error}
              </p>
            )}
            {error && errorField && (
              <Button appearance="ghost" onClick={() => goToField(errorField)}>
                Go to this setting
              </Button>
            )}
          </div>
        </div>
      </form>
      {section === "profile" && (
        <>
          <h2 className={sectionLabel}>Private equipment photos</h2>
          <p className={paragraph}>
            JPEG, PNG or WebP, up to 2 MB each. Only your account can access
            these photos.
          </p>
          <FileInput
            accept={photoTypes}
            maxSize={2 * 1024 * 1024}
            disabled={uploading}
            // The input holds no files: each one uploads as soon as it's chosen.
            value={[]}
            onValueChange={(files) => {
              const file = files[0];
              if (file) void upload(file);
            }}
            onReject={([rejected]) => {
              if (!rejected) return;
              setError(
                rejected.reasons.includes("file-too-large")
                  ? "Choose a photo under 2 MB."
                  : "Choose a JPEG, PNG or WebP photo.",
              );
            }}
          >
            <FileInputTrigger
              className={buttonVariants({ appearance: "outline" })}
            >
              Upload equipment photo
            </FileInputTrigger>
          </FileInput>
          {uploading && (
            <p className={paragraph} role="status">
              Uploading photo…
            </p>
          )}
          <div className="mb-4 grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
            {photos.map((p) => {
              // Photos that share a name show their place among them, on the
              // card and in the question, so each one reads differently.
              const same = photos.filter((other) => other.name === p.name);
              const name =
                same.length > 1
                  ? `${p.name} (${same.indexOf(p) + 1} of ${same.length})`
                  : p.name;
              return (
                <figure className="m-0" key={p.id}>
                  <img
                    className="inline aspect-square w-full rounded-md border border-border object-cover align-baseline"
                    src={`/api/photos/${p.id}`}
                    alt={name}
                    loading="lazy"
                  />
                  <figcaption className="text-xs/normal wrap-anywhere">
                    {name}
                  </figcaption>
                  <ConfirmButton
                    appearance="ghost"
                    aria-label={`Remove photo ${name}`}
                    question={{
                      title: "Remove photo?",
                      description: `Remove photo ${name}?`,
                      confirm: "Remove",
                    }}
                    agentConfirm={`Removes the photo ${name}`}
                    target={p.id}
                    onConfirm={async (source) => {
                      try {
                        await deletePhoto({ data: p.id });
                        setPhotos(await listPhotos());
                      } catch {
                        const message =
                          "Photo could not be removed. Retry when connected.";
                        setError(message);
                        if (source === "agent") throw new Error(message);
                      }
                    }}
                  >
                    Remove photo
                  </ConfirmButton>
                </figure>
              );
            })}
          </div>
          <h2 className={sectionLabel}>Data</h2>
          {sync.pending > 0 ? (
            <p className={paragraph} role="status">
              Finish syncing to export your account.
            </p>
          ) : (
            <Button
              appearance="outline"
              disabled={exporting}
              data-agent-confirm="Downloads a copy of all your Fitness data and photos to this device"
              onClick={async () => {
                setExporting(true);
                setError("");
                try {
                  const response = await fetch("/api/export");
                  // A newer Fitness release stores the records, or none
                  // can be read: the reply says what to do.
                  if (response.status === 409 || response.status === 503) {
                    showError(await response.text());
                    return;
                  }
                  if (!response.ok)
                    throw Error(
                      "Export could not be loaded. Check your connection and retry.",
                    );
                  const text = await response.text();
                  JSON.parse(text);
                  download("fitness-export.json", text);
                } catch {
                  showError(
                    "Export did not finish. No file was saved. Check your connection and try again.",
                  );
                } finally {
                  setExporting(false);
                }
              }}
            >
              {exporting
                ? "Preparing complete export…"
                : "Export account data and photos"}
            </Button>
          )}
          <p className="mt-0 mb-3.5 text-sm/normal text-muted-foreground">
            Finish syncing before exporting. Store your export privately.
          </p>
        </>
      )}
    </Page>
  );
}
const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const dayBase =
  "grid min-w-0 gap-0.5 rounded-sm border px-0.5 py-2 text-center text-[0.6875rem] text-muted-foreground wrap-anywhere";
/** A preview day's colours: strength in accent, runs in green, rest dashed. */
const dayClass = {
  strength: cn(dayBase, "border-accent-border bg-accent"),
  run: cn(dayBase, "border-done-border bg-done-soft"),
  rest: cn(dayBase, "border-dashed border-input bg-card"),
};
/** The next two weeks as the edited repeating week would schedule them. */
function RotationPreview({ draft }: { draft: Settings }) {
  const { today } = useAccount();
  if (
    !z.iso.date().safeParse(draft.startDate).success ||
    !draft.routines.length
  )
    return null;
  const monday = mondayOf(today);
  return (
    <section className="mt-0 mb-6 grid gap-3" aria-label="Next two weeks">
      {[0, 7].map((offset) => (
        <div key={offset}>
          <p className="mt-0 mb-1.5 text-sm/normal font-bold tracking-[-0.01em] text-secondary-foreground">
            Week of {formatShortDate(addDays(monday, offset))}
          </p>
          <ol className="m-0 grid list-none grid-cols-7 gap-1 p-0">
            {weekdays.map((name, index) => {
              const day = addDays(monday, offset + index);
              const plan = scheduled(draft, day);
              return (
                <li key={day} className={dayClass[plan.type]}>
                  <span>{name}</span>
                  <b
                    className={cn(
                      "text-[0.625rem] text-foreground sm:text-[0.75rem]",
                      plan.type === "rest" && "text-muted-foreground",
                    )}
                  >
                    {plan.type === "strength"
                      ? (plan.routine?.name ?? "Strength")
                      : plan.type === "run"
                        ? (plan.run?.name ?? "Run")
                        : "Rest"}
                  </b>
                  {plan.type === "run" && plan.run && (
                    <RunTimelineBar
                      timeline={runTimeline(plan.run)}
                      size="micro"
                      interactive={false}
                    />
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      ))}
      <p className="m-0 text-[0.8125rem] text-muted-foreground">
        Preview of the unsaved plan. Save to apply it to your week.
      </p>
    </section>
  );
}
