import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { PlanScreen } from "../components/activity-pages";
export const Route = createFileRoute("/_app/plan")({
  head: () => ({ meta: [{ title: "Workout plan · Fitness · bent.build" }] }),
  validateSearch: (
    search: Record<string, unknown>,
  ): { routineId: string; sessionId?: string } => ({
    sessionId: z.uuid().optional().catch(undefined).parse(search.sessionId),
    routineId: z.string().uuid().catch("").parse(search.routineId),
  }),
  component: Screen,
});
function Screen() {
  const { date, routineId, sessionId } = Route.useSearch();
  return (
    <PlanScreen
      key={`${date}:${routineId}:${sessionId}`}
      date={date ?? ""}
      routineId={routineId}
      sessionId={sessionId}
    />
  );
}
