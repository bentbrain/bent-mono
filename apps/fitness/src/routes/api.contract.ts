import { createFileRoute } from "@tanstack/react-router";
import { handleContractStatus } from "../server/contract";
export const Route = createFileRoute("/api/contract")({
  server: {
    handlers: {
      GET: () => handleContractStatus(),
    },
  },
});
