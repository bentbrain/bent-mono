import { Link, useLocation } from "@tanstack/react-router";
import { Button } from "@bent/ui/sdk/button";
import {
  dateSearch,
  displayLoad,
  formatShortDate,
  loadTypeWording,
  mondayOf,
  trainingRecords,
} from "@bent/fitness-contracts/domain";
import type { Settings } from "@bent/fitness-contracts/domain";
import {
  dailyWeights,
  strengthSeries,
  weeklySummary,
  weightTrend,
} from "@bent/fitness-contracts/progress";
import type { StrengthSeries } from "@bent/fitness-contracts/progress";
import { useAccount } from "./account-context";
import { pointText, strengthDetail, weighInDetail } from "./chart-details";
import { ChartPopover } from "./chart-popover";
import { PageRegion } from "./page-region";
import type { ChartDetail } from "./chart-popover";
import { cva } from "class-variance-authority";
import { cn } from "@bent/ui/utils";
import { Page } from "./ui/page";
import {
  MeasureNote,
  ScreenHead,
  SectionLabel,
  emptyClass,
  mutedTextClass,
  surfaceClass,
} from "./ui/screen-parts";

const sections = [
  { to: "/progress", name: "Overview" },
  { to: "/history", name: "Sessions" },
  { to: "/body", name: "Bodyweight" },
] satisfies { to: "/progress" | "/history" | "/body"; name: string }[];

/** Moves between the Progress overview, session history and bodyweight. */
export function ProgressTabs({ className }: { className?: string }) {
  const location = useLocation();
  return (
    // Named without "Progress", so it doesn't share words with that link.
    <PageRegion
      className={cn(
        "mb-5 grid grid-cols-[repeat(3,1fr)] gap-0.5 rounded-full bg-secondary p-[3px]",
        className,
      )}
      aria-label="Page sections"
    >
      {sections.map((section) => (
        <Button
          key={section.to}
          className="grid min-h-[38px] place-items-center rounded-full text-[0.875rem] font-semibold text-secondary-foreground no-underline aria-[current=page]:bg-card aria-[current=page]:text-foreground aria-[current=page]:shadow-[0_1px_3px] aria-[current=page]:shadow-ink/12"
          render={
            <Link
              to={section.to}
              search={{}}
              aria-current={
                location.pathname === section.to ? "page" : undefined
              }
            />
          }
        >
          {section.name}
        </Button>
      ))}
    </PageRegion>
  );
}

/**
 * A single-series line with first and latest values marked, and a popover
 * for each point.
 */
function Sparkline({
  values,
  label,
  name,
}: {
  values: { key: string; value: number; detail: () => ChartDetail }[];
  label: string;
  /** What the points are, read as the chart's slider name. */
  name: string;
}) {
  const width = 300;
  const height = 72;
  const low = Math.min(...values.map((v) => v.value));
  const high = Math.max(...values.map((v) => v.value));
  const spread = high - low || 1;
  const x = (index: number) =>
    values.length > 1
      ? 8 + (index / (values.length - 1)) * (width - 16)
      : width / 2;
  const y = (value: number) =>
    high === low
      ? height / 2
      : height - 10 - ((value - low) / spread) * (height - 20);
  return (
    <ChartPopover
      slot="sparkline"
      className="my-2.5 block h-auto w-full max-w-[480px] overflow-visible"
      frameClassName="max-w-[480px]"
      name={name}
      width={width}
      height={height}
      label={label}
      points={values.map((v, i) => ({ key: v.key, x: x(i), y: y(v.value) }))}
      detail={(index) => values[index]?.detail() ?? { title: "", rows: [] }}
    >
      <line
        data-slot="baseline"
        className="stroke-border stroke-1"
        vectorEffect="non-scaling-stroke"
        x1="0"
        x2={width}
        y1={height - 1}
        y2={height - 1}
      />
      <polyline
        className="fill-none stroke-chart-1 stroke-[2.5]"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
        points={values.map((v, i) => `${x(i)},${y(v.value)}`).join(" ")}
      />
      {values.map((v, i) => (
        <circle
          key={v.key}
          cx={x(i)}
          cy={y(v.value)}
          r={i === values.length - 1 ? 4 : 2.5}
          data-latest={i === values.length - 1 ? "" : undefined}
          className="fill-chart-1 stroke-card stroke-2"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </ChartPopover>
  );
}

const compareTerm = "text-[0.75rem] text-muted-foreground";
const compareValue = "mx-0 mt-0.5 mb-0 text-[0.875rem] font-[650] tabular-nums";

function StrengthCard({
  series,
  units,
  shared,
}: {
  series: StrengthSeries;
  units: Settings["units"];
  /** Whether another card has the same exercise name. */
  shared: boolean;
}) {
  const first = series.points[0];
  const latest = series.points.at(-1);
  if (!first || !latest) return null;
  const byLoad =
    series.mode === "reps" &&
    series.points.some((point) => point.loadKg !== first.loadKg);
  const measure =
    series.mode === "seconds"
      ? "Longest completed hold"
      : byLoad
        ? `Heaviest completed set, ${loadTypeWording(series.load, units).unit}`
        : series.load === "band"
          ? "Reps with a band"
          : `Reps at ${displayLoad(first.loadKg, units)} ${loadTypeWording(series.load, units).unit}`;
  let change = "";
  if (series.points.length > 1) {
    if (byLoad) {
      const delta =
        displayLoad(latest.loadKg, units) - displayLoad(first.loadKg, units);
      change = delta
        ? `${delta > 0 ? "+" : ""}${Math.round(delta * 100) / 100} ${units}`
        : "No change";
    } else {
      const delta = latest.value - first.value;
      change = delta
        ? `${delta > 0 ? "+" : ""}${delta} ${series.mode === "seconds" ? "s" : "reps"}`
        : "No change";
    }
  }
  const variant = `${
    series.mode === "seconds"
      ? "Timed"
      : `Reps · ${loadTypeWording(series.load, units).tag}`
  }${series.side ? " · each side" : ""}`;
  return (
    <article data-slot="strength-card" className={cn(surfaceClass, "p-4")}>
      <header className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
        <h3 className="mt-0 mb-1 text-[0.9375rem]">{series.name}</h3>
        <span className="inline-flex items-center gap-1 rounded-full bg-muted px-[9px] py-[3px] text-[0.75rem] font-semibold whitespace-nowrap text-secondary-foreground">
          {variant}
        </span>
      </header>
      {series.points.length > 1 ? (
        <>
          <p className="mt-1.5 mb-0 text-[0.875rem] text-muted-foreground">
            <strong className="text-[1.375rem] font-[750] text-done-soft-foreground tabular-nums">
              {change}
            </strong>{" "}
            since {formatShortDate(first.date)}
          </p>
          <Sparkline
            // Cards that share a name, like a timed and a counted plank,
            // add what they measure, so an agent can name either chart.
            // Each side comes first, so no name sits inside another.
            name={`${series.name} sessions${
              shared
                ? ` (${series.side ? "each side, " : ""}${
                    series.mode === "seconds"
                      ? "timed"
                      : `reps, ${loadTypeWording(series.load, units).tag.toLowerCase()}`
                  })`
                : ""
            }`}
            label={`${series.name}: ${measure}, ${series.points.length} sessions from ${pointText(first, series, units)} to ${pointText(latest, series, units)}.`}
            values={series.points.map((point, index) => ({
              // The workout, which keeps the selection on its session when
              // another session on the same date is removed.
              key: point.workoutId ?? `${point.date}:${index}`,
              value: byLoad ? displayLoad(point.loadKg, units) : point.value,
              detail: () => strengthDetail(series, index, units),
            }))}
          />
          <dl className="m-0 grid grid-cols-[1fr_1fr] gap-2 border-t border-border pt-2.5">
            <div>
              <dt className={compareTerm}>
                First · {formatShortDate(first.date)}
              </dt>
              <dd className={compareValue}>
                {pointText(first, series, units)}
              </dd>
            </div>
            <div>
              <dt className={compareTerm}>
                Latest · {formatShortDate(latest.date)}
              </dt>
              <dd className={compareValue}>
                {pointText(latest, series, units)}
              </dd>
            </div>
          </dl>
          <MeasureNote className="text-[0.75rem]">{measure}</MeasureNote>
        </>
      ) : (
        <p className={mutedTextClass}>
          One session so far: {pointText(latest, series, units)} on{" "}
          {formatShortDate(latest.date)}. The trend starts after your next
          session.
        </p>
      )}
    </article>
  );
}

/** One of the screen's titled parts. */
const panelClass = "mb-7";

/** A link that stands on its own line, with a 44px touch target. */
const linkClass =
  "inline-flex min-h-11 items-center gap-1.5 font-semibold no-underline hover:underline";

const cell = "border-b border-border px-3.5 py-2.5 text-left max-[600px]:p-2";
const headCell = cn(
  cell,
  "bg-muted text-[0.75rem] font-semibold text-muted-foreground",
);

/**
 * One session square: done is filled, planned is outlined, a session past
 * the plan is faint, and padding keeps the columns lined up.
 */
const pipVariants = cva(
  "size-3 flex-none rounded-[4px] max-[600px]:size-2.5 max-[600px]:rounded-[3px]",
  {
    variants: {
      state: {
        done: "bg-emphasis inset-ring-[1.5px] inset-ring-emphasis",
        planned: "inset-ring-[1.5px] inset-ring-emphasis",
        none: "inset-ring-1 inset-ring-border-strong",
        pad: "",
      },
    },
  },
);

export function ProgressScreen() {
  const { sync, settings, today } = useAccount();
  const start = mondayOf(settings.startDate);
  const weeks = weeklySummary(settings, sync.records, today, 8).filter(
    (week) =>
      week.monday >= start || week.strength.done > 0 || week.runs.done > 0,
  );
  const series = strengthSeries(sync.records, settings.exerciseLinks);
  const daily = dailyWeights(sync.records);
  const trend = weightTrend(daily);
  const recent = trainingRecords(sync.records)
    .flatMap((record) =>
      (record.data.kind === "workout" && record.data.finishedAt) ||
      record.data.kind === "run"
        ? [{ id: record.id, data: record.data }]
        : [],
    )
    .sort((a, b) => b.data.date.localeCompare(a.data.date))
    .slice(0, 5);
  const shown = (kg: number) =>
    `${(Math.round(displayLoad(kg, settings.units) * 10) / 10).toFixed(1)} ${settings.units}`;
  const maxPlanned = Math.min(
    7,
    Math.max(
      1,
      ...weeks.map((w) =>
        Math.max(
          w.strength.planned,
          w.strength.done,
          w.runs.planned,
          w.runs.done,
        ),
      ),
    ),
  );
  return (
    <Page
      className="block gap-0 wrap-normal"
      data-feedback-private
      data-feedback-redact
    >
      <ScreenHead ket>Progress</ScreenHead>
      <ProgressTabs />
      <section className={panelClass} aria-labelledby="consistency">
        <SectionLabel id="consistency" className="mb-3">
          Sessions by week
        </SectionLabel>
        {weeks.length ? (
          <>
            <table
              data-slot="consistency"
              className={cn(
                surfaceClass,
                "w-full border-separate border-spacing-0 overflow-hidden text-[0.875rem] [&_tbody_tr:last-child>*]:border-b-0",
              )}
            >
              <thead>
                <tr>
                  <th scope="col" className={headCell}>
                    Week of
                  </th>
                  <th scope="col" className={headCell}>
                    Strength
                  </th>
                  <th scope="col" className={headCell}>
                    Runs
                  </th>
                </tr>
              </thead>
              <tbody>
                {[...weeks].reverse().map((week) => (
                  <tr key={week.monday}>
                    <th
                      scope="row"
                      className={cn(
                        cell,
                        "font-[650] whitespace-nowrap max-[600px]:whitespace-normal",
                      )}
                    >
                      {formatShortDate(week.monday).slice(4)}
                      {week.monday === mondayOf(today) ? (
                        <small className="text-[0.8125rem] font-semibold text-emphasis">
                          {" "}
                          · this week
                        </small>
                      ) : null}
                    </th>
                    {[week.strength, week.runs].map((count, index) => (
                      <td key={index} className={cn(cell, "whitespace-nowrap")}>
                        <span
                          className="inline-flex gap-1 align-middle max-[600px]:gap-[3px]"
                          aria-hidden="true"
                        >
                          {Array.from(
                            {
                              length: Math.min(
                                7,
                                Math.max(count.planned, count.done, 1),
                              ),
                            },
                            (_, i) => (
                              <i
                                key={i}
                                className={pipVariants({
                                  state:
                                    i < count.done
                                      ? "done"
                                      : i < count.planned
                                        ? "planned"
                                        : "none",
                                })}
                              />
                            ),
                          )}
                          {Array.from(
                            {
                              length:
                                maxPlanned -
                                Math.min(
                                  7,
                                  Math.max(count.planned, count.done, 1),
                                ),
                            },
                            (_, i) => (
                              <i
                                key={`pad-${i}`}
                                className={pipVariants({ state: "pad" })}
                              />
                            ),
                          )}
                        </span>
                        <span className="ml-2 text-[0.8125rem] font-semibold text-secondary-foreground tabular-nums max-[600px]:mt-1 max-[600px]:ml-0 max-[600px]:block">
                          {count.planned
                            ? `${count.done}/${count.planned}`
                            : `${count.done} done`}
                        </span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <MeasureNote>
              Filled squares are completed sessions; open squares are planned
              sessions not recorded. Weeks before your plan start show completed
              sessions only. Removed workouts do not count.
            </MeasureNote>
          </>
        ) : (
          <p className={mutedTextClass}>
            Weeks appear here from your plan start date.
          </p>
        )}
        <MeasureNote>Weeks run Monday to Sunday.</MeasureNote>
      </section>
      <section className={panelClass} aria-labelledby="bodyweight">
        <SectionLabel id="bodyweight" className="mb-3">
          Bodyweight
        </SectionLabel>
        {trend.average !== null ? (
          <div data-slot="weight-summary" className={cn(surfaceClass, "p-4.5")}>
            <p className="mt-0 mb-1 grid gap-0.5 text-secondary-foreground">
              <strong className="text-[2.25rem] leading-[1.1] font-[750] tracking-[-0.03em] text-foreground tabular-nums">
                {shown(trend.average)}
              </strong>
              <span>
                average of the latest {trend.count} weigh-in
                {trend.count === 1 ? "" : "s"}
              </span>
            </p>
            <p className="mt-0 mb-1 text-secondary-foreground">
              {trend.change !== null
                ? `${trend.change > 0 ? "+" : trend.change < 0 ? "−" : "±"}${shown(Math.abs(trend.change))} compared with the ${trend.comparedCount} weigh-in${trend.comparedCount === 1 ? "" : "s"} before.`
                : "Record more than 7 weigh-ins to compare averages."}
            </p>
            {daily.length > 1 && (
              <Sparkline
                name="Weigh-in chart"
                label={`Bodyweight across ${Math.min(daily.length, 30)} recorded dates.`}
                values={daily.slice(-30).map((point, index, shownDays) => ({
                  key: point.date,
                  value: point.kg,
                  detail: () => weighInDetail(shownDays, index, settings.units),
                }))}
              />
            )}
          </div>
        ) : (
          <p className={emptyClass}>
            No weigh-ins yet. Record one to start your trend.
          </p>
        )}
        <Button className={linkClass} render={<Link to="/body" search={{}} />}>
          Bodyweight details and weigh-ins
        </Button>
      </section>
      <section className={panelClass} aria-labelledby="strength">
        <SectionLabel id="strength" className="mb-3">
          Strength by exercise
        </SectionLabel>
        {series.length ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
            {series.map((item) => (
              <StrengthCard
                key={item.key}
                series={item}
                units={settings.units}
                shared={series.some(
                  (other) => other !== item && other.name === item.name,
                )}
              />
            ))}
          </div>
        ) : (
          <p className={emptyClass}>
            Finish a workout to start tracking each exercise. Each card compares
            your first and latest completed sets.
          </p>
        )}
      </section>
      <section className={panelClass} aria-labelledby="recent">
        <SectionLabel id="recent" className="mb-3">
          Recent sessions
        </SectionLabel>
        {recent.length ? (
          <ul
            data-slot="session-list"
            className={cn(surfaceClass, "m-0 mb-1 list-none px-4")}
          >
            {recent.map((session) => (
              <li
                key={session.id}
                className="[&+&]:border-t [&+&]:border-border"
              >
                <Button
                  className="group grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-0.5 py-3 text-foreground no-underline"
                  render={
                    <Link
                      to="/history"
                      search={dateSearch(session.data.date, today)}
                    />
                  }
                >
                  <span className="row-span-2 self-center text-[0.8125rem] font-semibold text-muted-foreground">
                    {formatShortDate(session.data.date)}
                  </span>
                  <strong className="font-[650] group-hover:text-emphasis">
                    {session.data.kind === "run"
                      ? "Easy run"
                      : session.data.name}
                  </strong>
                  <small className="text-[0.8125rem] text-muted-foreground">
                    {session.data.kind === "run"
                      ? `${session.data.minutes} min · ${session.data.distanceKm} km`
                      : `${session.data.exercises.reduce((n, e) => n + e.sets.filter((s) => s.done).length, 0)} sets done`}
                  </small>
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className={emptyClass}>
            Your completed workouts and runs will appear here.
          </p>
        )}
        <Button
          className={linkClass}
          render={<Link to="/history" search={{}} />}
        >
          All sessions
        </Button>
      </section>
    </Page>
  );
}
