import { cloudflare } from "@cloudflare/vite-plugin";
import vinext from "vinext";
import { locationDefines } from "./config/location";
import { releaseDefines } from "./config/release";
import { publicMetadata } from "./config/public-metadata";
import { defineConfig } from "vite";

const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";

export default defineConfig(({ mode }) => {
  // Keep the local Worker registry project-local. Local Worker state defaults
  // to .cloudflare/state; the Worker smoke test points it at a temporary
  // directory. Application environment belongs in ignored `.env*` files.
  process.env.CLOUDFLARE_DEV_REGISTRY_PATH ??= ".cloudflare/registry";
  const statePath = process.env.HOME_WORKER_STATE_PATH;

  return {
    ...(isCodexSeatbeltSandbox
      ? { server: { watch: { useFsEvents: false, usePolling: true } } }
      : {}),
    define: { ...locationDefines(mode, "public"), ...releaseDefines() },
    plugins: [
      publicMetadata(),
      vinext(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        ...(statePath ? { persistState: { path: statePath } } : {}),
      }),
    ],
  };
});
