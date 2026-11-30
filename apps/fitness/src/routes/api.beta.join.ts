import { createFileRoute } from "@tanstack/react-router";
import { joinBeta } from "../server/beta";

export const Route = createFileRoute("/api/beta/join")({
  server: { handlers: { GET: joinBeta } },
});
