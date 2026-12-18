import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "home-bent-build",
    compatibilityDate: "2026-05-15",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "worker/index.ts",
    workersDev: true,
    observability: {
      enabled: true,
    },
    domains: ["home.bent.build"],
    env: {
      PUBLIC_LAYOUT_BUCKET: bindings.r2({
        name: "home-bent-build-layout",
      }),
      // Deploys keep the Worker's existing secret and refuse to run without it.
      PUBLIC_SYNC_TOKEN: bindings.secret(),
    },
  },
});
