import { useEffect, useId, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@bent/ui/sdk/button";
import { Meter } from "@bent/ui/sdk/meter";
import {
  addDays,
  dateSearch,
  foodSummary,
  formNutrients,
  formatDate,
  formatShortDate,
  matchesSavedMeal,
  mealEntryError,
  mealFromSaved,
  mealNutrientValues,
  mealSchema,
  nutrientCoverage,
  nutrientInfo,
  nutrientList,
  nutrientNote,
  nutrientTone,
  nutrientTotals,
  regularSchema,
  retainedNutrition,
  roundedTargetRemaining,
  totals,
  trackedNutrients,
} from "@bent/fitness-contracts/domain";
import type { Entity, Settings } from "@bent/fitness-contracts/domain";
import type { Sync } from "../sync";
import { useAccount } from "./account-context";
import { foodDayDetail } from "./chart-details";
import { ChartCard, spokenDetail, useDismiss } from "./chart-popover";
import { DateBar } from "./date-bar";
import { Checkbox } from "@bent/ui/sdk/field";
import { TextField } from "./fields";
import { Icon } from "./icons";
import { savedMealLabels } from "./meal-names";
import {
  EditConflict,
  editStatus,
  removeSeen,
  seenTarget,
} from "./record-edit";
import type { Opened } from "./record-edit";
import { ConfirmButton } from "./confirm";
import { Disclosure } from "@bent/ui/sdk/disclosure";
import { cn } from "@bent/ui/utils";
import { Page } from "./ui/page";
import {
  MeasureNote,
  ScreenHead,
  SectionLabel,
  emptyClass,
  mutedTextClass,
  recordButtonClass,
  recordListClass,
  recordRowClass,
  recordTextClass,
  surfaceClass,
} from "./ui/screen-parts";
type Meal = Extract<Entity, { kind: "meal" }>;
export function Nutrition({
  sync,
  date,
  settings,
}: {
  sync: Sync;
  date: string;
  settings: Settings;
}) {
  const { today } = useAccount();
  const [error, setError] = useState("");
  const total = totals(sync.records, date);
  const tracked = trackedNutrients(settings);
  // Every nutrient field the form has shown stays until it resets, so a
  // tracking change made elsewhere never drops a typed value.
  const [shownFields, setShownFields] = useState(tracked);
  const fields = formNutrients(shownFields, tracked);
  const fieldKey = fields.join();
  useEffect(() => {
    if (fields.length > shownFields.length) setShownFields(fields);
  }, [fieldKey]);
  const eaten = nutrientTotals(sync.records, date);
  const [notice, setNotice] = useState("");
  // The meal version the form opened with. Saving checks it is still current.
  const [editing, setEditing] = useState<Opened<Meal>>();
  const opened = useRef<Opened<Meal>>(undefined);
  const [formVersion, setFormVersion] = useState(0);
  const [checked, setChecked] = useState<"changed" | "removed">();
  const live = editing
    ? sync.records.find((record) => record.id === editing.id)
    : undefined;
  const derived = editStatus(editing, live);
  const status = derived === "current" ? checked : derived;
  const form = useRef<HTMLFormElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!editing?.id) return;
    nameInput.current?.scrollIntoView({ block: "center" });
    nameInput.current?.focus({ preventScroll: true });
  }, [editing?.id, formVersion]);
  const meals = sync.records.filter(
    (record) => record.data.kind === "meal" && record.data.date === date,
  );
  /** Opens a version in the form. `reload` replaces the typed values. */
  function open(next: Opened<Meal> | undefined, reload = true) {
    opened.current = next;
    setEditing(next);
    setChecked(undefined);
    if (!reload) return;
    setShownFields(trackedNutrients(settings));
    setFormVersion((value) => value + 1);
  }
  function savedVersion() {
    const target = opened.current;
    const current = target ? sync.latest(target.id) : undefined;
    return target && current?.data?.kind === "meal"
      ? { id: target.id, revision: current.revision, data: current.data }
      : undefined;
  }
  /**
   * Saves the form over `target`, or as new food without one. `source` is
   * the version the form opened, whose values for untracked nutrients stay.
   */
  function save(
    element: HTMLFormElement,
    target: Opened<Meal> | undefined,
    source = target,
  ) {
    const data = new FormData(element);
    // Values for nutrients the account doesn't track stay on the meal.
    const values = mealNutrientValues(source?.data ?? {});
    for (const nutrient of fields) {
      const text = String(data.get(nutrient) ?? "").trim();
      if (text === "") delete values[nutrient];
      else values[nutrient] = Number(text);
    }
    const calories = Number(data.get("calories"));
    const protein = Number(data.get("protein"));
    const result = mealSchema.safeParse({
      kind: "meal",
      date: target?.data.date ?? date,
      name: data.get("name"),
      calories,
      protein,
      nutrition: retainedNutrition(source?.data, {
        calories,
        protein,
        ...values,
      }),
      ...values,
    });
    if (!result.success) {
      setError(mealEntryError(fields));
      return;
    }
    if (target) {
      const state = editStatus(target, sync.latest(target.id));
      if (state !== "current") {
        setChecked(state);
        setError("");
        return;
      }
    }
    if (!sync.put(result.data, target?.id, target?.revision ?? 0)) return;
    const duplicate = sync.records.some(
      (record) =>
        record.data.kind === "regular" &&
        matchesSavedMeal(record.data, result.data),
    );
    if (data.get("regular") && !duplicate)
      sync.put(
        regularSchema.parse({
          kind: "regular",
          name: result.data.name,
          calories: result.data.calories,
          protein: result.data.protein,
          nutrition: result.data.nutrition,
          ...mealNutrientValues(result.data),
        }),
      );
    setNotice(
      `${target ? "Updated" : "Added"} ${result.data.name} for ${formatDate(result.data.date)}.${data.get("regular") && duplicate ? " It is already in Regular meals." : ""}`,
    );
    open(undefined);
    element.reset();
    setError("");
  }
  const shown = editing?.data;
  const saved = live?.data.kind === "meal" ? live.data : undefined;
  const regulars = sync.records.flatMap((record) =>
    record.data.kind === "regular" ? [{ ...record, data: record.data }] : [],
  );
  const labels = savedMealLabels(regulars, formatDate(date));
  const left = {
    calories: roundedTargetRemaining(settings.calories, total.calories),
    protein: roundedTargetRemaining(settings.protein, total.protein),
  };
  const recentDays = Array.from({ length: 7 }, (_, i) => addDays(date, i - 6));
  const highest = Math.max(
    settings.calories,
    ...recentDays.map((day) => totals(sync.records, day).calories),
  );
  return (
    <Page
      // From 900px the saved meals, form and log sit beside the last 7 days.
      className="block gap-0 wrap-normal min-[900px]:grid min-[900px]:grid-cols-[minmax(0,1fr)_320px] min-[900px]:items-start min-[900px]:gap-x-6 min-[900px]:gap-y-0 min-[900px]:*:col-start-1 min-[900px]:[&>[data-slot=food-side]]:col-start-2 min-[900px]:[&>[data-slot=food-side]]:row-[3/span_8]"
      data-feedback-redact
      data-feedback-private
    >
      <ScreenHead ket>Food</ScreenHead>
      <DateBar path="/food" step />
      <div
        data-slot="food-totals"
        className="mb-3 grid grid-cols-2 gap-2.5"
        aria-label={`Totals for ${formatDate(date)}`}
      >
        <div className={dayTotal.tile}>
          <strong className={dayTotal.value}>
            {Math.round(total.calories)}
          </strong>
          <span className={dayTotal.label}>of {settings.calories} kcal</span>
          <Meter
            className={dayTotal.meter}
            aria-label="Calories toward the daily target"
            tone={left.calories < 0 ? "missed" : "default"}
            value={total.calories}
            max={settings.calories}
            getValueLabel={() =>
              `${Math.round(total.calories)} of ${settings.calories} kcal`
            }
          />
          <small className={dayTotal.note}>
            {left.calories >= 0
              ? `${left.calories} kcal left`
              : `${-left.calories} kcal over`}
          </small>
        </div>
        <div className={dayTotal.tile}>
          <strong className={dayTotal.value}>
            {Math.round(total.protein)}g
          </strong>
          <span className={dayTotal.label}>of {settings.protein}g protein</span>
          <Meter
            className={dayTotal.meter}
            aria-label="Protein toward the daily target"
            tone={left.protein > 0 ? "default" : "done"}
            value={total.protein}
            max={settings.protein}
            getValueLabel={() =>
              `${Math.round(total.protein)}g of ${settings.protein}g`
            }
          />
          <small className={dayTotal.note}>
            {left.protein > 0
              ? `${left.protein}g to go`
              : "Protein target reached"}
          </small>
        </div>
      </div>
      {tracked.length > 0 && (
        <div
          data-slot="food-totals"
          className="mb-3 grid grid-cols-[repeat(auto-fit,minmax(100px,1fr))] gap-2"
          aria-label={`${nutrientList(tracked)} for ${formatDate(date)}`}
        >
          {tracked.map((nutrient) => {
            const { label } = nutrientInfo[nutrient];
            const target = settings.nutrients?.[nutrient]?.target ?? null;
            const grams = eaten[nutrient].grams;
            const coverage = nutrientCoverage(eaten[nutrient], eaten.meals);
            return (
              <div className={nutrientTotal.tile} key={nutrient}>
                <strong className={nutrientTotal.value}>
                  {Math.round(grams)}g
                </strong>
                <span className={nutrientTotal.label}>
                  {target === null
                    ? label.toLowerCase()
                    : `of ${target}g ${label.toLowerCase()}`}
                </span>
                {target !== null && (
                  <Meter
                    className={nutrientTotal.meter}
                    aria-label={`${label} toward the daily target`}
                    tone={nutrientTone(nutrient, grams, target)}
                    value={grams}
                    max={target}
                    getValueLabel={() => `${Math.round(grams)}g of ${target}g`}
                  />
                )}
                {target !== null && (
                  <small className={nutrientTotal.note}>
                    {nutrientNote(nutrient, grams, target)}
                  </small>
                )}
                {coverage && (
                  <small
                    className={cn(
                      nutrientTotal.note,
                      "font-normal text-secondary-foreground",
                    )}
                  >
                    {coverage}
                  </small>
                )}
              </div>
            );
          })}
        </div>
      )}
      <p
        role="status"
        className="mt-0 mb-2 text-[0.875rem] text-done-soft-foreground empty:mb-0"
      >
        {notice}
      </p>
      <SectionLabel className="mt-6">Saved meals</SectionLabel>
      {regulars.length ? (
        <ul className="-mx-gutter mt-0 mb-1 flex [scrollbar-width:none] list-none items-start gap-2 overflow-x-auto px-gutter pt-0.5 pb-2 min-[900px]:mx-0 min-[900px]:flex-wrap min-[900px]:px-0">
          {regulars.map((r) => (
            // Saved meal cards hold up to 18rem and wrap long names.
            <li key={r.id} className="max-w-[min(18rem,100%)] flex-none">
              <Button
                className={cn(
                  surfaceClass,
                  "grid min-h-16 min-w-[156px] gap-0.5 rounded-md px-3.5 py-2.5 text-left text-foreground transition-[border-color,background-color] duration-150 hover:border-accent-border hover:bg-accent",
                )}
                aria-label={labels.get(r.id)?.add}
                onClick={() => {
                  if (sync.put(mealFromSaved(r.data, date)))
                    setNotice(`Added ${r.data.name} for ${formatDate(date)}.`);
                }}
              >
                <strong className="flex items-start gap-1.5 font-[650] wrap-anywhere">
                  <Icon
                    name="plus"
                    size={14}
                    // Centred on the name's first line.
                    className="size-[18px] rounded-full bg-emphasis p-0.5 text-emphasis-foreground supports-[margin-top:1lh]:mt-[calc((1lh-18px)/2)]"
                  />
                  {r.data.name}
                </strong>
                <small className="text-[0.75rem] wrap-anywhere text-muted-foreground">
                  {foodSummary(r.data, tracked)}
                </small>
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className={mutedTextClass}>
          Tick Save as a regular meal when you add food to reuse it here with
          one tap.
        </p>
      )}
      <form
        ref={form}
        data-slot="food-form"
        className={cn(
          surfaceClass,
          // The first field, the meal's name, takes the whole row.
          "mt-4 mb-2 grid grid-cols-2 gap-3 p-4.5 [&>:nth-child(2)]:col-span-full",
          editing && "border-emphasis shadow-none ring-3 ring-accent",
        )}
        key={`${editing?.id ?? "new"}:${formVersion}`}
        onSubmit={(e) => {
          e.preventDefault();
          save(e.currentTarget, opened.current);
        }}
      >
        <SectionLabel className="col-span-full m-0">
          {editing ? "Edit food" : "Add food"}
        </SectionLabel>
        <TextField
          label="Meal or snack"
          ref={nameInput}
          name="name"
          required
          maxLength={160}
          placeholder="e.g. Yoghurt and berries"
          defaultValue={shown?.name ?? ""}
        />
        <TextField
          label="Calories · kcal"
          defaultValue={shown?.calories ?? ""}
          name="calories"
          type="number"
          inputMode="decimal"
          min="0"
          max="10000"
          step="any"
          required
        />
        <TextField
          label="Protein · g"
          defaultValue={shown?.protein ?? ""}
          name="protein"
          type="number"
          inputMode="decimal"
          min="0"
          max="500"
          step="any"
          required
        />
        {fields.length > 0 && (
          <div className="col-span-full grid grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-3">
            {fields.map((nutrient) => (
              <TextField
                key={nutrient}
                label={`${nutrientInfo[nutrient].label} · g, optional`}
                defaultValue={shown?.[nutrient] ?? ""}
                name={nutrient}
                type="number"
                inputMode="decimal"
                min="0"
                max={nutrientInfo[nutrient].mealMax}
                step="any"
              />
            ))}
          </div>
        )}
        <Checkbox
          className="col-span-full"
          name="regular"
          label="Save as a regular meal"
        />
        {status && (
          <EditConflict
            status={status}
            noun="food"
            current={
              saved
                ? `${saved.name} · ${foodSummary(saved, tracked)}`
                : undefined
            }
            onKeepMine={() => {
              const next = savedVersion();
              if (!next) return;
              open(next, false);
              if (form.current) save(form.current, next);
            }}
            onUseCurrent={() => open(savedVersion())}
            onSaveAsNew={() => {
              if (form.current) save(form.current, undefined, opened.current);
            }}
          />
        )}
        <div className="col-span-full flex flex-wrap gap-2">
          <Button
            appearance="primary"
            type="submit"
            className="flex-[1_1_160px]"
            disabled={Boolean(status)}
          >
            {editing ? "Save food changes" : "Add food"}
          </Button>
          {editing && (
            <Button appearance="outline" onClick={() => open(undefined)}>
              Cancel edit
            </Button>
          )}
        </div>
        {error && (
          <p
            role="alert"
            className="col-span-full mt-0 mb-4 text-missed-soft-foreground"
          >
            {error}
          </p>
        )}
      </form>
      <SectionLabel className="mt-6">Logged on {formatDate(date)}</SectionLabel>
      {meals.length ? (
        <ul data-slot="entries" className={recordListClass}>
          {meals.map(
            (r, index) =>
              r.data.kind === "meal" && (
                <li data-slot="list-row" className={recordRowClass} key={r.id}>
                  <div className={recordTextClass}>
                    <strong>{r.data.name}</strong>
                    <p>{foodSummary(r.data, tracked)}</p>
                  </div>
                  <Button
                    appearance="outline"
                    className={recordButtonClass}
                    aria-label={`Edit ${r.data.name}`}
                    onClick={() =>
                      r.data.kind === "meal" &&
                      open({ id: r.id, revision: r.revision, data: r.data })
                    }
                  >
                    Edit
                  </Button>
                  <ConfirmButton
                    appearance="ghost"
                    className={recordButtonClass}
                    aria-label={`Remove ${r.data.name}`}
                    question={{
                      title: `Remove ${r.data.name}?`,
                      confirm: "Remove",
                    }}
                    // Its calories and day tell same-name entries apart.
                    agentConfirm={`Removes ${entryWords(meals, index)} from ${formatDate(date)}`}
                    target={seenTarget(r)}
                    onConfirm={(source) => {
                      if (!removeSeen(sync, r) && source === "agent")
                        throw new Error(
                          "The entry wasn't removed. The save status at the top of the page shows why.",
                        );
                    }}
                  >
                    Remove
                  </ConfirmButton>
                </li>
              ),
          )}
        </ul>
      ) : (
        <p className={emptyClass}>
          No food recorded for this date. Add a meal or choose a regular meal.
        </p>
      )}
      <aside data-slot="food-side" className="mt-2 min-[900px]:mt-0">
        <SectionLabel className="mt-5 min-[900px]:mt-0">
          Last 7 days
        </SectionLabel>
        <DayStrip
          days={recentDays}
          date={date}
          today={today}
          highest={highest}
          target={settings.calories}
          records={sync.records}
        />
        <MeasureNote>
          Bars show calories logged each day. The dashed line is your{" "}
          {settings.calories} kcal target. Hover over or focus a day to see its
          calories, protein and what is left.{" "}
          <Button
            className="underline"
            render={<Link to="/settings" search={{}} />}
          >
            Change targets
          </Button>
        </MeasureNote>
        {regulars.length > 0 && (
          <Disclosure className="mb-3" summary="Manage saved meals">
            <ul data-slot="saved-list" className={recordListClass}>
              {regulars.map((r) => (
                <li data-slot="saved-row" className={recordRowClass} key={r.id}>
                  <div className={recordTextClass}>
                    <strong>{r.data.name}</strong>
                    <p>{foodSummary(r.data, tracked)}</p>
                  </div>
                  <ConfirmButton
                    appearance="ghost"
                    className={recordButtonClass}
                    aria-label={labels.get(r.id)?.remove}
                    question={{
                      title: `Remove ${r.data.name}?`,
                      description: "Food you already logged stays on its day.",
                      confirm: "Remove",
                    }}
                    // The control's own words, which tell same-name meals apart.
                    agentConfirm={`Removes the ${(labels.get(r.id)?.remove ?? `Remove saved meal ${r.data.name}`).replace(/^Remove /, "")}`}
                    target={seenTarget(r)}
                    onConfirm={(source) => {
                      if (!removeSeen(sync, r) && source === "agent")
                        throw new Error(
                          "The saved meal wasn't removed. The save status at the top of the page shows why.",
                        );
                    }}
                  >
                    Remove
                  </ConfirmButton>
                </li>
              ))}
            </ul>
          </Disclosure>
        )}
      </aside>
    </Page>
  );
}

/** A day's total against its target: calories and protein. */
const dayTotal = {
  tile: cn(surfaceClass, "grid p-4"),
  value:
    "text-[1.875rem] leading-[1.1] font-[750] tracking-[-0.02em] tabular-nums",
  label: "text-[0.875rem] text-secondary-foreground",
  meter: "mt-3 mb-2",
  note: "text-[0.8125rem] font-semibold text-muted-foreground",
};

/** A tracked nutrient's total, in a smaller tile. */
const nutrientTotal = {
  tile: cn(surfaceClass, "grid p-3"),
  value:
    "text-[1.375rem] leading-[1.1] font-[750] tracking-[-0.02em] tabular-nums",
  label: "text-[0.8125rem] text-secondary-foreground",
  meter: "mt-2 mb-1.5 [--bent-meter-height:6px]",
  note: "text-[0.75rem] font-semibold text-muted-foreground",
};

/**
 * Calories for each of the last seven days against the target. Each day
 * links to its log. Below the days, a space kept for them shows the totals
 * of the day hovered or focused, else of the day this page shows, so the
 * page doesn't move and the totals never cover another day.
 */
function DayStrip({
  days,
  date,
  today,
  highest,
  target,
  records,
}: {
  days: string[];
  date: string;
  today: string;
  highest: number;
  target: number;
  records: Sync["records"];
}) {
  const [active, setActive] = useState<number | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const described = useId();
  const day = active === null ? undefined : days[active];
  const shown = day ?? (days.includes(date) ? date : undefined);
  useDismiss(active !== null, () => setActive(null), frame);
  return (
    <div
      data-slot="chart-frame"
      className="relative"
      ref={frame}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") setActive(null);
      }}
    >
      <ol
        data-slot="day-strip"
        className={cn(
          surfaceClass,
          "m-0 mb-2 grid list-none grid-cols-7 items-end gap-1.5 px-3.5 pt-4 pb-3",
        )}
        aria-label="Calories for the last 7 days"
      >
        {days.map((day, index) => {
          const eaten = totals(records, day);
          const value = eaten.calories;
          return (
            <li
              key={day}
              onPointerEnter={() => setActive(index)}
              onFocus={() => setActive(index)}
              onBlur={() => setActive(null)}
            >
              <Button
                className="group grid justify-items-center gap-1.5 text-[0.6875rem] font-semibold text-muted-foreground no-underline aria-[current=page]:font-[750] aria-[current=page]:text-emphasis aria-[current=page]:underline aria-[current=page]:decoration-2 aria-[current=page]:underline-offset-3"
                render={
                  <Link
                    to="/food"
                    search={dateSearch(day, today)}
                    activeOptions={{ exact: true }}
                    aria-current={day === date ? "page" : undefined}
                    aria-label={`${formatDate(day)}: ${Math.round(value)} kcal`}
                    aria-describedby={`${described}-${index}`}
                  />
                }
              >
                <span
                  data-slot="bar"
                  className="relative h-[84px] w-full group-aria-[current=page]:rounded-[6px] group-aria-[current=page]:outline-2 group-aria-[current=page]:outline-offset-3 group-aria-[current=page]:outline-emphasis"
                >
                  <span
                    data-slot="fill"
                    className="absolute inset-x-[15%] bottom-0 rounded-t-[6px] rounded-b-[3px] bg-chart-1 group-hover:bg-emphasis group-aria-[current=page]:bg-emphasis"
                    // eslint-disable-next-line fitness/no-inline-style -- The bar's height is the day's calories, known only at runtime.
                    style={{ height: `${(value / highest) * 100}%` }}
                  />
                  <i
                    data-slot="target"
                    className="absolute inset-x-0 border-t-2 border-dashed border-secondary-foreground ring-1 ring-card"
                    // eslint-disable-next-line fitness/no-inline-style -- The target line's height is the target, known only at runtime.
                    style={{
                      bottom: `${(target / highest) * 100}%`,
                    }}
                  />
                </span>
                {formatShortDate(day).split(" ")[0]}
              </Button>
              <span id={`${described}-${index}`} className="sr-only">
                {spokenDetail(foodDayDetail(day, eaten, target))}
              </span>
            </li>
          );
        })}
      </ol>
      <div data-slot="chart-detail" className="min-h-[6.25rem]">
        {shown && (
          <ChartCard
            flow
            detail={foodDayDetail(shown, totals(records, shown), target)}
          />
        )}
      </div>
    </div>
  );
}

/**
 * How an approval names a logged entry, within the 200 characters UI SDK
 * shows: its place among entries that read the same, then its calories and
 * protein, then its name, shortened, so a long name can't hide the rest.
 */
function entryWords(entries: { data: Entity }[], index: number) {
  const round = (value: number) => Math.round(value * 10) / 10;
  const words = ({ data }: { data: Entity }) =>
    data.kind === "meal"
      ? `${round(data.calories)} kcal, ${round(data.protein)}g protein: ${data.name.length > 60 ? `${data.name.slice(0, 59)}…` : data.name}`
      : "this entry";
  const own = entries[index];
  if (!own) return "this entry";
  const same = entries.filter((entry) => words(entry) === words(own));
  return same.length > 1
    ? `entry ${same.indexOf(own) + 1} of ${same.length} that read the same, ${words(own)}`
    : words(own);
}
