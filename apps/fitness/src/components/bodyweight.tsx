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
    <section data-feedback-redact data-feedback-private>
      <header className="page-head">
        <p className="eyebrow">Progress</p>
        <h1>Bodyweight</h1>
      </header>
      <ProgressTabs />
      <DateBar path="/body" step />
      <div className="card">
        <p className="eyebrow">Latest 7 weigh-ins · average</p>
        <strong className="big-number">
          {average !== null ? rounded(average) : "—"}{" "}
          <small>{settings.units}</small>
        </strong>
        {points.length ? (
          <ChartPopover
            className="weight-chart"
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
              stroke="var(--accent)"
              strokeWidth="3"
            />
            {points.map((w) => (
              <circle
                key={w.id}
                cx={x(w.date)}
                cy={y(w.kg)}
                r="4"
                fill="var(--accent)"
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
            <text x="30" y="240">
              {first ? formatShortDate(first.date) : ""}
            </text>
            <text x="570" y="240" textAnchor="end">
              {last && last.date !== first?.date
                ? formatShortDate(last.date)
                : ""}
            </text>
          </ChartPopover>
        ) : (
          <p>Add your first weigh-in to start the chart.</p>
        )}
      </div>
      {points.length > 0 && (
        <p className="chart-legend">
          Blue line: each weigh-in. Dashed black line: average of up to 7
          weigh-ins ending on that date. Dotted lines mark your highest and
          lowest weigh-ins in this view. Hover over or tap the chart, or use the
          arrow keys, to see each date's weigh-in, average and change.
        </p>
      )}
      <form
        className="card form-grid"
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
        {error && <p role="alert">{error}</p>}
      </form>
      <Disclosure summary="All weigh-ins">
        {[...daily].reverse().map((w) => (
          <div className="list-row" key={w.id}>
            <span>{formatDate(w.date)}</span>
            <strong>
              {displayLoad(w.kg, settings.units)} {settings.units}
            </strong>
            <ConfirmButton
              appearance="ghost"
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
      <p className="muted">
        Compare trends over 2–3 weeks under similar weighing conditions.
        Carbohydrate changes and starting creatine can change water weight. Give
        those changes time to settle before adjusting calories.
      </p>
    </section>
  );
}
