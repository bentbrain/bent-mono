import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import cloudflareConfig from "../cloudflare.config";
import packageJson from "../package.json";
import {
  containsText,
  publicOutputDirectories,
} from "../scripts/build-privacy.mjs";

const canary = "synthetic_private_binding_canary_test";
const fixtures: string[] = [];

afterEach(async () => {
  for (const fixture of fixtures.splice(0))
    await rm(fixture, { recursive: true, force: true });
});

async function buildFixture(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "bent-home-privacy-"));
  fixtures.push(root);
  for (const directory of publicOutputDirectories)
    await mkdir(join(root, directory), { recursive: true });
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

async function leakingDirectories(root: string) {
  const leaks: string[] = [];
  for (const directory of publicOutputDirectories)
    if (await containsText(join(root, directory), canary))
      leaks.push(directory);
  return leaks;
}

test("privacy check scans the deployable Worker output and vinext build metadata", async () => {
  expect(publicOutputDirectories).toEqual([".cloudflare/output", "dist"]);
  const clean = await buildFixture({
    ".cloudflare/output/v1/workers/default/bundle/index.js": "export {}",
    ".cloudflare/output/v1/workers/default/assets/_next/static/chunks/a.js":
      "public",
    "dist/server/vinext-server.json": "{}",
  });
  expect(await leakingDirectories(clean)).toEqual([]);
});

test("privacy check refuses a private binding in the Worker bundle or its assets", async () => {
  for (const path of [
    ".cloudflare/output/v1/workers/default/bundle/index.js",
    ".cloudflare/output/v1/workers/default/assets/_next/static/chunks/a.js",
    ".cloudflare/output/v1/workers/default/worker.config.json",
  ]) {
    const root = await buildFixture({ [path]: `media_player.${canary}` });
    expect(await leakingDirectories(root)).toEqual([".cloudflare/output"]);
  }
});

test("privacy check refuses a private binding in vinext build metadata", async () => {
  const root = await buildFixture({
    "dist/server/vinext-server.json": `{"entity":"media_player.${canary}"}`,
  });
  expect(await leakingDirectories(root)).toEqual(["dist"]);
});

test("privacy check fails closed when the build output is missing", async () => {
  const root = await mkdtemp(join(tmpdir(), "bent-home-privacy-"));
  fixtures.push(root);
  for (const directory of publicOutputDirectories)
    await expect(containsText(join(root, directory), canary)).rejects.toThrow();
});

test("public deploy rebuilds before uploading the Build Output", () => {
  expect(packageJson.scripts["deploy:public"]).toBe(
    "bun run build && cf deploy --prebuilt",
  );
});

test("Worker configuration keeps the production name, domain, bucket and sync secret", () => {
  const { worker } = cloudflareConfig;
  expect(worker.name).toBe("home-bent-build");
  expect(worker.domains).toEqual(["home.bent.build"]);
  expect(worker.env).toEqual({
    PUBLIC_LAYOUT_BUCKET: { type: "r2", name: "home-bent-build-layout" },
    // A declared secret is inherited on deploy, and the deploy stops when the
    // Worker does not already have it.
    PUBLIC_SYNC_TOKEN: { type: "secret" },
  });
});
