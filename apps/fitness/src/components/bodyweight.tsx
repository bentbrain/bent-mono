import { useState } from "react";
import { Button } from "@bent/ui/sdk/button";
import {
  displayLoad,
  formatDate,
  formatShortDate,
  toKg,
  weightSchema,
} from "@bent/fitness-contracts/domain";
import type { Settings } from "@bent/fitness-contracts/domain";
import type { Sync } from "../sync";
import { ChartPopover } from "./chart-popover";
import { weighInDetail } from "./chart-details";
import { DateBar } from "./date-bar";
import { TextField } from "./fields";
import { ProgressTabs } from "./progress-screen";
import { ConfirmButton } from "./confirm";
import { Disclosure } from "@bent/ui/sdk/disclosure";
import { removeSeen, seenTarget } from "./record-edit";
import { cn } from "@bent/ui/utils";
import { Page } from "./ui/page";
import {
  ScreenHead,
  mutedTextClass,
  recordButtonClass,
  recordRowClass,
  recordTextClass,
  surfaceClass,
} from "./ui/screen-parts";

/** The card these weigh-in parts sit on. */
const cardClass = cn(surfaceClass, "mb-4 p-4.5");

/** The chart's date, high and low labels. */
const chartText = "fill-muted-foreground font-sans text-[13px] font-semibold";

export function Bodyweight({
  sync,
  date,
  settings,
}: {
  sync: Sync;
  date: string;
  settings: Settings;
}) {
  const [error, setError] = useState("");
  const weights = sync.records
    .flatMap((r) =>
      r.data.kind === "weight"
        ? [{ ...r.data, id: r.id, revision: r.revision, record: r }]
        : [],
    )
    .sort((a, b) => a.date.localeCompare(b.date));
  const daily = weights.filter(
    (w, i) => weights.findLastIndex((v) => v.date === w.date) === i,
  );
  const points = daily.slice(-60);
  const lowest = Math.min(...points.map((w) => w.kg)),
    highest = Math.max(...points.map((w) => w.kg));
  const min = lowest - 0.5,
    max = highest + 0.5;
  const rounded = (kg: number) =>
    (Math.round(displayLoad(kg, settings.units) * 10) / 10).toFixed(1);
  const shown = (kg: number) => `${rounded(kg)} ${settings.units}`;
  const first = points[0],
    last = points.at(-1);
  const x = (date: string) =>
    first && last && last.date !== first.date
      ? 30 +
        ((Date.parse(date) - Date.parse(first.date)) /
          (Date.parse(last.date) - Date.parse(first.date))) *
          540
      : 300;
  const y = (kg: number) => 175 - ((kg - min) / (max - min)) * 125;
  const trend = points.map((point, index) => {
    const window = points.slice(Math.max(0, index - 6), index + 1);
    return {
      date: point.date,
      kg: window.reduce((sum, item) => sum + item.kg, 0) / window.length,
    };
  });
  const recent = daily.slice(-7);
  const average = recent.length
    ? recent.reduce((n, w) => n + w.kg, 0) / recent.length
    : null;
  return (
    <Page
      className="block gap-0 wrap-normal"
      data-feedback-redact
      data-feedback-private
    >
      <ScreenHead>Bodyweight</ScreenHead>
      <ProgressTabs />
      <DateBar path="/body" step />
      <div className={cardClass}>
        <p className="mt-0 mb-1 text-[0.8125rem] font-semibold text-muted-foreground">
          Latest 7 weigh-ins · average
        </p>
        <strong
          data-slot="big-number"
          className="text-[2.25rem] leading-[1.1] font-[750] tracking-[-0.03em] text-foreground tabular-nums"
        >
          {average !== null ? rounded(average) : "—"}{" "}
          <small className="text-[1rem] font-semibold text-muted-foreground">
            {settings.units}
          </small>
        </strong>
        {points.length ? (
          <ChartPopover
            slot="weight-chart"
            className="mt-3 block h-auto max-h-80 w-full text-secondary-foreground"
            name="Weigh-in chart"
            width={600}
            height={250}
            plot={{ top: 36, bottom: 190 }}
            label={`Bodyweight across ${points.length} recorded dates, from ${shown(lowest)} to ${shown(highest)}. All weigh-ins are listed below.`}
            points={points.map((w) => ({
              key: w.date,
              x: x(w.date),
              y: y(w.kg),
            }))}
            detail={(index) =>
              weighInDetail(points, index, settings.units, {
                kg: trend[index]?.kg ?? 0,
                count: Math.min(index + 1, 7),
              })
            }
          >
            {[
              { kg: highest, name: "High" },
              { kg: lowest, name: "Low" },
            ]
              .slice(0, lowest === highest ? 1 : 2)
              .map((line) => (
                <g key={line.name}>
                  <line
                    x1="30"
                    x2="570"
                    y1={y(line.kg)}
                    y2={y(line.kg)}
                    stroke="currentColor"
                    opacity=".25"
                    strokeDasharray="2 6"
                  />
                  <text
                    className={chartText}
                    x="570"
                    y={line.name === "High" ? y(line.kg) - 10 : y(line.kg) + 28}
                    textAnchor="end"
                  >
                    {line.name} {shown(line.kg)}
                  </text>
                </g>
              ))}
            <polyline
              points={points.map((w) => `${x(w.date)},${y(w.kg)}`).join(" ")}
              fill="none"
              stroke="var(--chart-1)"
              strokeWidth="3"
            />
            {points.map((w) => (
              <circle
                key={w.id}
                cx={x(w.date)}
                cy={y(w.kg)}
                r="4"
                fill="var(--chart-1)"
              />
            ))}
            <polyline
              points={trend
                .map((point) => `${x(point.date)},${y(point.kg)}`)
                .join(" ")}
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeDasharray="8 5"
            />
            <text className={chartText} x="30" y="240">
              {first ? formatShortDate(first.date) : ""}
            </text>
            <text className={chartText} x="570" y="240" textAnchor="end">
              {last && last.date !== first?.date
                ? formatShortDate(last.date)
                : ""}
            </text>
          </ChartPopover>
        ) : (
          <p className="mt-0 mb-4">
            Add your first weigh-in to start the chart.
          </p>
        )}
      </div>
      {points.length > 0 && (
        <p className="mt-0 mb-[1em] text-[0.8125rem] text-muted-foreground">
          Solid line: each weigh-in. Dashed line: average of up to 7 weigh-ins
          ending on that date. Dotted lines mark your highest and lowest
          weigh-ins in this view. Hover over or tap the chart, or use the arrow
          keys, to see each date's weigh-in, average and change.
        </p>
      )}
      <form
        className={cn(
          cardClass,
          "grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3.5",
        )}
        onSubmit={(e) => {
          e.preventDefault();
          const f = e.currentTarget;
          const data = new FormData(f);
          const result = weightSchema.safeParse({
            kind: "weight",
            date: data.get("date"),
            kg: toKg(Number(data.get("weight")), settings.units),
          });
          if (!result.success) {
            setError("Enter a valid date and weight.");
            return;
          }
          const existing = sync.records.find(
            (r) => r.data.kind === "weight" && r.data.date === result.data.date,
          );
          if (sync.put(result.data, existing?.id)) {
            f.reset();
            setError("");
          }
        }}
      >
        <TextField
          label="Date"
          // Apart from the date bar's "Choose date".
          context="weigh-in"
          name="date"
          type="date"
          defaultValue={date}
          required
        />
        <TextField
          label={`Weight · ${settings.units}`}
          name="weight"
          type="number"
          inputMode="decimal"
          min={Math.ceil(displayLoad(20, settings.units) * 10) / 10}
          max={Math.floor(displayLoad(500, settings.units) * 10) / 10}
          step="0.01"
          required
        />
        <Button type="submit" appearance="primary">
          Save weigh-in
        </Button>
        {error && (
          <p
            role="alert"
            className="col-span-full mt-0 mb-4 text-missed-soft-foreground"
          >
            {error}
          </p>
        )}
      </form>
      <Disclosure className="mb-3" summary="All weigh-ins">
        {[...daily].reverse().map((w) => (
          <div data-slot="list-row" className={recordRowClass} key={w.id}>
            <span className={recordTextClass}>{formatDate(w.date)}</span>
            <strong className="font-[650]">
              {displayLoad(w.kg, settings.units)} {settings.units}
            </strong>
            <ConfirmButton
              appearance="ghost"
              className={recordButtonClass}
              aria-label={`Remove weigh-in ${formatDate(w.date)}`}
              question={{
                title: "Remove weigh-in?",
                description: `Remove weigh-in for ${formatDate(w.date)}?`,
                confirm: "Remove",
              }}
              agentConfirm={`Removes the weigh-in for ${formatDate(w.date)}`}
              // Acts on the weigh-in the person saw, not a newer one.
              target={seenTarget(w.record)}
              onConfirm={(source) => {
                if (!removeSeen(sync, w.record) && source === "agent")
                  throw new Error(
                    "The weigh-in wasn't removed. The save status at the top of the page shows why.",
                  );
              }}
            >
              Remove
            </ConfirmButton>
          </div>
        ))}
      </Disclosure>
      <p className={mutedTextClass}>
        Compare trends over 2–3 weeks under similar weighing conditions.
        Carbohydrate changes and starting creatine shift water weight; let them
        settle before adjusting calories.
      </p>
    </Page>
  );
}
