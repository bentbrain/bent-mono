import { useEffect, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Button } from "@bent/ui/sdk/button";
import { appContract } from "@bent/fitness-contracts";
import {
  formatDate,
  localDate,
  sessionMinutes,
} from "@bent/fitness-contracts/domain";
import type { CustomExercise, Exercise } from "@bent/fitness-contracts/domain";
import {
  proposalCustomExercises,
  proposedPrescription,
} from "@bent/fitness-contracts/proposal";
import type { StoredPlan } from "@bent/fitness-contracts/proposal";
import { decidePlanProposal, planProposal } from "../server/proposals";
import { useAccount } from "./account-context";
import { ExerciseThumb, prescriptionText, writtenLabel } from "./exercises";
import { weekdays } from "@bent/fitness-contracts/running";
import { RunSteps } from "./run-plan";
import { Icon } from "./icons";
import { Disclosure } from "@bent/ui/sdk/disclosure";

type Review = Awaited<ReturnType<typeof planProposal>>;
const dayTypes = { strength: "Strength", run: "Run", rest: "Rest" } as const;

/** Loads the pending proposal; `null` until it has loaded. */
function usePendingProposal() {
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState("");
  const [loads, setLoads] = useState(0);
  useEffect(() => {
    let active = true;
    planProposal({ data: { contract: appContract } })
      .then((value) => {
        if (active) setReview(value);
      })
      .catch(() => {
        if (active)
          setError("Plan proposals could not load. Reload to try again.");
      });
    return () => {
      active = false;
    };
  }, [loads]);
  return { review, error, reload: () => setLoads((count) => count + 1) };
}

/**
 * Exercises as the plan records them, with names and modes from the
 * catalogue or the written exercises in `library`.
 */
function routineExercises(
  routine: NonNullable<StoredPlan["routines"]>[number],
  library: ReadonlyMap<string, CustomExercise>,
) {
  return routine.exercises.flatMap((proposed): Exercise[] => {
    const exercise = proposedPrescription(proposed, library);
    return exercise ? [exercise] : [];
  });
}

/** A notice on the week screen while a proposal waits for review. */
export function ProposalNotice() {
  const { review } = usePendingProposal();
  if (!review?.proposal) return null;
  return (
    <div className="proposal-notice card">
      <p>
        <strong>Your assistant proposed a new training plan.</strong> Your plan
        stays the same until you accept it.
      </p>
      <Button appearance="outline" render={<Link to="/proposal" />}>
        Review plan
      </Button>
    </div>
  );
}

export function ProposalScreen() {
  const { sync, today, settings } = useAccount();
  const navigate = useNavigate();
  const { review, error: loadError, reload } = usePendingProposal();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** Set once Fitness confirmed the decision but the new plan didn't load. */
  const [decided, setDecided] = useState(false);
  async function decide(
    request: Parameters<typeof decidePlanProposal>[0]["data"],
  ) {
    setBusy(true);
    setError("");
    try {
      const outcome = await settle(request);
      if (outcome === "done") await navigate({ to: "/" });
    } finally {
      setBusy(false);
    }
  }
  /** Records the decision and loads the new plan. */
  async function settle(
    request: Parameters<typeof decidePlanProposal>[0]["data"],
  ) {
    try {
      const result = await decidePlanProposal({
        data: { ...request, contract: appContract },
      });
      if (result.error) {
        setError(result.error);
        // The settings changed since the review loaded: show it afresh.
        if (result.stale) reload();
        return "failed";
      }
    } catch {
      setError(
        "Fitness couldn't confirm this change. Reload to see whether your plan changed.",
      );
      return "failed";
    }
    if (request.decision === "accepted" && !(await sync.retry())) {
      setDecided(true);
      setError("Your new plan is saved. Reload to see it.");
      return "failed";
    }
    return "done";
  }
  const head = (
    <Button className="back-link" render={<Link to="/" />}>
      <Icon name="back" size={16} /> Back to week
    </Button>
  );
  if (loadError)
    return (
      <section className="proposal-screen">
        {head}
        <p role="alert">{loadError}</p>
      </section>
    );
  if (!review) return <section className="proposal-screen">{head}</section>;
  const { proposal, review: check } = review;
  if (!proposal)
    return (
      <section className="proposal-screen">
        {head}
        <header className="page-head">
          <h1>Plan proposal</h1>
        </header>
        <p className="empty">
          No plan is waiting for review. Ask your assistant to propose one.
        </p>
      </section>
    );
  const { plan } = proposal;
  const library = proposalCustomExercises(settings, plan);
  const written = plan.customExercises ?? [];
  const blocked = !check?.ok;
  const unsaved = sync.pending > 0;
  const changes = check?.changes ?? [];
  const acceptText =
    plan.routines || plan.schedule
      ? `Accepting applies the changes above and resets future dated overrides for strength, easy runs and rest from ${formatDate(today)}.`
      : "Accepting updates your run schedule.";
  return (
    <section
      className="proposal-screen"
      data-feedback-private
      data-feedback-redact
    >
      {head}
      <header className="page-head">
        <p className="eyebrow">
          Plan proposal ·{" "}
          {formatDate(
            localDate(settings.timezone, new Date(proposal.createdAt)),
          )}
        </p>
        <h1>New training plan</h1>
        {plan.goal && <p className="subtitle">{plan.goal}</p>}
      </header>
      <div className="plan-summary input-notice">
        <p>{plan.summary}</p>
      </div>
      {plan.schedule && (
        <>
          <h2 className="section-label">Your week</h2>
          <ul className="proposal-week">
            {plan.schedule.map((type, index) => (
              <li key={weekdays[index]}>
                <span>{weekdays[index]}</span>
                <strong>{dayTypes[type]}</strong>
              </li>
            ))}
          </ul>
        </>
      )}
      {[
        ...weekdays.flatMap((weekday) => {
          const run = plan.weeklyRuns?.[weekday];
          return run ? [{ when: `Every ${weekday}`, run }] : [];
        }),
        ...Object.entries(plan.datedRuns ?? {})
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([date, run]) => ({ when: formatDate(date), run })),
      ].map(({ when, run }) => (
        <section className="card proposal-routine" key={when}>
          <h2>{run.name}</h2>
          <p>{when}</p>
          <RunSteps run={run} />
        </section>
      ))}
      {plan.routines?.map((routine) => {
        const exercises = routineExercises(routine, library);
        return (
          <section className="proposal-routine" key={routine.id}>
            <h2 className="section-label">{routine.name}</h2>
            <p className="subtitle">
              About{" "}
              {sessionMinutes(
                { id: routine.id, name: routine.name, exercises },
                false,
              )}{" "}
              min · {exercises.length} exercises
            </p>
            <div className="plan-list">
              {exercises.map((exercise, index) => (
                <article
                  className="proposal-exercise"
                  key={`${exercise.id}:${index}`}
                >
                  <ExerciseThumb id={exercise.id} />
                  <div>
                    <h3>{exercise.name}</h3>
                    <p className="prescription">{prescriptionText(exercise)}</p>
                    {library.has(exercise.id) && (
                      <p className="written-by">{writtenLabel}</p>
                    )}
                  </div>
                </article>
              ))}
            </div>
          </section>
        );
      })}
      {written.length > 0 && (
        <section className="proposal-written">
          <h2 className="section-label">{writtenLabel}</h2>
          <p className="subtitle">
            Your assistant wrote the steps for{" "}
            {written.length === 1 ? "this exercise" : "these exercises"}.
            Accepting adds {written.length === 1 ? "it" : "them"} to Exercises
            with the written guide.
          </p>
          {written.map((exercise) => (
            <Disclosure
              className="proposal-guide card"
              key={exercise.id}
              summary={exercise.name}
            >
              <h3>Set up</h3>
              <p>{exercise.setup}</p>
              <h3>Move</h3>
              <ol className="steps">
                {exercise.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              <h3>Watch for</h3>
              <p>{exercise.avoid}</p>
            </Disclosure>
          ))}
        </section>
      )}
      {changes.length > 0 && (
        <div className="proposal-changes card">
          <h2>Also changes</h2>
          <dl>
            {changes.map((change) => (
              <div key={change.label}>
                <dt>{change.label}</dt>
                <dd>
                  {change.to}
                  <span>Now: {change.from}</span>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {check && check.warnings.length > 0 && (
        <div className="proposal-warnings card">
          <h2>Worth checking</h2>
          <ul>
            {check.warnings.map((warning) => (
              <li key={`${warning.path}:${warning.message}`}>
                {warning.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      {check && !check.ok && (
        <div className="error" role="alert">
          <p>
            This plan no longer fits your account. Ask your assistant for a new
            one.
          </p>
          <ul>
            {check.errors.map((problem) => (
              <li key={`${problem.path}:${problem.message}`}>
                {problem.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="finish-bar">
        <p>{acceptText}</p>
        {unsaved && <p>Finish saving your changes before accepting.</p>}
        <div className="proposal-actions">
          {decided ? (
            <Button
              appearance="primary"
              onClick={() => window.location.reload()}
            >
              Reload
            </Button>
          ) : (
            <>
              <Button
                appearance="primary"
                disabled={busy || blocked || unsaved || !check}
                data-agent-confirm={acceptText}
                onClick={() =>
                  check &&
                  void decide({
                    id: proposal.id,
                    decision: "accepted",
                    reviewedRevision: check.revision,
                  })
                }
              >
                Accept plan
              </Button>
              <Button
                appearance="outline"
                disabled={busy}
                data-agent-confirm="Dismisses this proposed plan"
                onClick={() =>
                  void decide({ id: proposal.id, decision: "dismissed" })
                }
              >
                Dismiss
              </Button>
            </>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
  );
}
