import { useState } from "react";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { Button } from "@bent/ui/sdk/button";
import {
  defaultSettings,
  localDate,
  settingsId,
} from "@bent/fitness-contracts/domain";
import {
  displayUnits,
  firstPlan,
  planSummary,
  setupCopy,
} from "@bent/fitness-contracts/onboarding";
import type { Sync } from "../sync";
import { cn } from "@bent/ui/utils";
import { ChoiceField, TextField } from "./fields";
import { Ket } from "./ket";
import { cardVariants } from "./ui/card";
import { Page } from "./ui/page";
import { textLinkVariants } from "./ui/text-link";

const muted = "mt-0 mb-3.5 text-sm/normal text-muted-foreground";

export function Onboarding({
  sync,
  assistantAvailable,
  betaOpen,
}: {
  sync: Sync;
  assistantAvailable: boolean;
  betaOpen: boolean;
}) {
  const navigate = useNavigate();
  const fromAssistantSetup = useLocation({
    select: (location) => location.pathname === "/setup-assistant",
  });
  const [timezone] = useState(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const [starter] = useState(() =>
    defaultSettings(localDate(timezone), timezone),
  );
  const [goal, setGoal] = useState(starter.goal);
  const [units, setUnits] = useState(starter.units);
  const [error, setError] = useState("");
  const summary = planSummary(starter);

  function save(assistant: boolean) {
    const plan = firstPlan(timezone, goal, units);
    if (!plan) {
      setError(setupCopy.goalError);
      return;
    }
    setError("");
    if (!sync.put(plan, settingsId, 0)) return;
    if (assistant) void navigate({ to: "/setup-assistant", search: {} });
    else if (fromAssistantSetup) void navigate({ to: "/", search: {} });
  }

  return (
    <Page
      className={cn(cardVariants(), "mb-4 block p-6 sm:p-6")}
      data-feedback-private
    >
      <div className="inline-flex items-center gap-2.5">
        <Ket expression="nudge" motion size={112} />
        <h1 className="m-0">{setupCopy.title}</h1>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3.5">
        <h2 className="col-span-full m-0">{setupCopy.profile}</h2>
        <TextField
          label={setupCopy.goal}
          value={goal}
          onValueChange={(value) => {
            setGoal(value);
            setError("");
          }}
          maxLength={160}
          keepFilled
        />
        <ChoiceField
          label={setupCopy.units}
          items={displayUnits}
          value={units}
          onValueChange={(value) => {
            if (value === "kg" || value === "lb") setUnits(value);
          }}
        />
        <p className={muted}>Timezone · {timezone}</p>
        {error && (
          <p
            role="alert"
            className="col-span-full mt-0 mb-4 rounded-md border border-missed-border bg-missed-soft px-4 py-3.5"
          >
            {error}
          </p>
        )}
      </div>
      <h2 className="mt-0 mb-3">{setupCopy.starter}</h2>
      <p className="mt-0 mb-4">{setupCopy.starterDescription}</p>
      <div className="my-4 flex flex-wrap items-center gap-[0.65rem]">
        <Button appearance="primary" onClick={() => save(false)}>
          {setupCopy.save}
        </Button>
        {assistantAvailable && (
          <Button appearance="outline" onClick={() => save(true)}>
            {setupCopy.assistant}
          </Button>
        )}
      </div>
      {assistantAvailable && (
        <p className={muted}>{setupCopy.assistantDescription}</p>
      )}
      <dl className="my-4 grid grid-cols-2 gap-2.5">
        {[
          { term: "Strength", value: summary.strength },
          { term: "Runs", value: summary.runs },
          { term: "Food", value: summary.food },
        ].map(({ term, value }) => (
          <div
            key={term}
            className="rounded-md border border-transparent bg-muted px-4 py-3.5 last:odd:col-span-full"
          >
            <dt className="mb-1 text-[0.8125rem] font-semibold text-muted-foreground">
              {term}
            </dt>
            <dd className="m-0 grid gap-2 text-[0.9375rem] font-semibold text-foreground">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-0 mb-4">{summary.introduction}</p>
      {betaOpen && (
        <Button
          className={cn(
            textLinkVariants({ kind: "standalone" }),
            "hover:decoration-1",
          )}
          render={<Link to="/beta" />}
        >
          Join the iPhone beta
        </Button>
      )}
    </Page>
  );
}
