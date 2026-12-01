import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { RunScreen } from "../components/activity-pages";
export const Route = createFileRoute("/_app/run")({
  head: () => ({ meta: [{ title: "Run · Fitness · bent.build" }] }),
  validateSearch: (
    search: Record<string, unknown>,
  ): { runId?: string; editPlan?: boolean } => ({
    runId: z.string().uuid().optional().catch(undefined).parse(search.runId),
    editPlan: search.editPlan === true ? true : undefined,
  }),
  component: Screen,
});
function Screen() {
  const { date, runId, editPlan } = Route.useSearch();
  return (
    <RunScreen
      key={`${date}:${runId}:${editPlan}`}
      date={date ?? ""}
      runId={runId}
      editPlan={editPlan}
    />
  );
}
