import { createFileRoute } from "@tanstack/react-router";
import { handleDeletionCron } from "../server/account-deletion";

export const Route = createFileRoute("/api/cron/fitness-account-deletion")({
  server: { handlers: { GET: ({ request }) => handleDeletionCron(request) } },
});
