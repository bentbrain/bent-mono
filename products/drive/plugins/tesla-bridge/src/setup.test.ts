import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmod,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { z } from "zod";

const pendingSchema = z.object({ state: z.string(), createdAt: z.string() });

void test("a Tesla sign-in works once and expires after 10 minutes", async () => {
  const home = await mkdtemp(join(tmpdir(), "tesla-bridge-setup-"));
  let exchanges = 0;
  const tesla = createServer((_request, response) => {
    exchanges += 1;
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        access_token: "access",
        refresh_token: "refresh",
        expires_in: 3_600,
      }),
    );
  });
  tesla.listen(0, "127.0.0.1");
  await once(tesla, "listening");
  const address = tesla.address();
  assert.ok(address !== null && typeof address === "object");
  const endpoint = `http://127.0.0.1:${address.port}`;

  const folder = join(home, ".config", "tesla-bridge");
  const stateFile = join(folder, "oauth-state.json");
  const tokenFile = join(folder, "tokens.json");
  const codeFile = join(home, "code.json");

  const setup = async (...options: string[]) => {
    const child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        fileURLToPath(new URL("setup.ts", import.meta.url)),
        ...options,
      ],
      {
        env: {
          HOME: home,
          PATH: process.env.PATH,
          TESLA_APP_DOMAIN: "app.example.test",
          TESLA_CLIENT_ID: "client",
          TESLA_CLIENT_SECRET: "secret",
          TESLA_FLEET_API_BASE_URL: endpoint,
          TESLA_REDIRECT_URI: "https://app.example.test/callback",
          TESLA_SCOPES: "openid offline_access vehicle_device_data",
          TESLA_TOKEN_ENDPOINT: endpoint,
        },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    let errors = "";
    child.stderr.on("data", (chunk: Buffer) => {
      errors += chunk.toString();
    });
    await once(child, "close");
    return errors;
  };
  const exchange = async (state: string) => {
    await writeFile(codeFile, JSON.stringify({ code: "code", state }));
    return await setup("exchange-code", "--code-file", codeFile);
  };
  const readPending = async () =>
    pendingSchema.loose().parse(JSON.parse(await readFile(stateFile, "utf8")));

  try {
    assert.equal(await setup("authorize-url"), "");
    const { state } = await readPending();
    assert.match(await exchange("another sign-in"), /did not match/);
    assert.equal(await exchange(state), "");
    assert.equal((await stat(tokenFile)).mode & 0o777, 0o600);
    assert.equal(exchanges, 1);
    assert.deepEqual(await readdir(folder), ["tokens.json"]);
    assert.deepEqual(await readdir(home), [".config"]);
    assert.match(await exchange(state), /ENOENT/);

    await setup("authorize-url");
    const pending = await readPending();
    await writeFile(
      stateFile,
      JSON.stringify({
        ...pending,
        createdAt: new Date(Date.now() - 11 * 60 * 1_000).toISOString(),
      }),
    );
    assert.match(await exchange(pending.state), /expired/);
    assert.deepEqual(await readdir(folder), ["tokens.json"]);
    assert.equal(exchanges, 1);

    // A shared folder is reported before the sign-in is used up.
    await setup("authorize-url");
    const { state: laterState } = await readPending();
    await chmod(folder, 0o755);
    assert.match(await exchange(laterState), /chmod 700/);
    assert.equal(exchanges, 1);
    assert.equal((await readPending()).state, laterState);
    assert.match(await setup("authorize-url"), /chmod 700/);
    assert.match(await setup("check"), /chmod 700/);
  } finally {
    tesla.close();
    await rm(home, { force: true, recursive: true });
  }
});
