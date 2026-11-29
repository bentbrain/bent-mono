import { createFileRoute } from "@tanstack/react-router";
import { handleIllustrationReport } from "../server/app-api";
export const Route = createFileRoute("/api/app/illustration-reports")({
  server: {
    handlers: {
      POST: ({ request }) => handleIllustrationReport(request),
    },
  },
});
