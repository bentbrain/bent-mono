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
import { ChoiceField, TextField } from "./fields";
import { Ket } from "./ket";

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
    <section className="welcome card" data-feedback-private>
      <div className="ket-row">
        <Ket expression="nudge" motion size={112} />
        <h1>{setupCopy.title}</h1>
      </div>
      <div className="form-grid">
        <h2>{setupCopy.profile}</h2>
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
        <p className="muted">Timezone · {timezone}</p>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </div>
      <h2>{setupCopy.starter}</h2>
      <p>{setupCopy.starterDescription}</p>
      <div className="setup-actions">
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
        <p className="muted">{setupCopy.assistantDescription}</p>
      )}
      <dl className="tally">
        <div>
          <dt>Strength</dt>
          <dd>{summary.strength}</dd>
        </div>
        <div>
          <dt>Runs</dt>
          <dd>{summary.runs}</dd>
        </div>
        <div>
          <dt>Food</dt>
          <dd>{summary.food}</dd>
        </div>
      </dl>
      <p>{summary.introduction}</p>
      {betaOpen && (
        <Button className="text-link" render={<Link to="/beta" />}>
          Join the iPhone beta
        </Button>
      )}
    </section>
  );
}
