import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { RunScreen } from "../components/activity-pages";
export const Route = createFileRoute("/_app/run")({
  head: () => ({ meta: [{ title: "Run · Fitness · bent.build" }] }),
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    runId?: string;
    editPlan?: boolean;
    sessionId?: string;
    addSession?: boolean;
  } => ({
    sessionId: z.uuid().optional().catch(undefined).parse(search.sessionId),
    addSession: search.addSession === true ? true : undefined,
    runId: z.string().uuid().optional().catch(undefined).parse(search.runId),
    editPlan: search.editPlan === true ? true : undefined,
  }),
  component: Screen,
});
function Screen() {
  const { date, runId, editPlan, sessionId, addSession } = Route.useSearch();
  return (
    <RunScreen
      key={`${date}:${runId}:${editPlan}:${sessionId}:${addSession}`}
      date={date ?? ""}
      runId={runId}
      editPlan={editPlan}
      sessionId={sessionId}
      addSession={addSession}
    />
  );
}
