import { createFileRoute } from "@tanstack/react-router";
import {
  assistantSetupEndpoint,
  configurationReady,
  publicSignupEnabled,
} from "../server/config";

export const Route = createFileRoute("/api/setup")({
  server: {
    handlers: {
      GET: () =>
        Response.json(
          {
            publicSignup: configurationReady() && publicSignupEnabled(),
            assistantSetup: assistantSetupEndpoint() !== null,
          },
          { headers: { "Cache-Control": "no-store" } },
        ),
    },
  },
});
