import { expect, test } from "bun:test";

test("the move command prints no part of a malformed database URL", async () => {
  const password = "synthetic-password-4815";
  const child = Bun.spawn(["bun", "scripts/photos-to-r2.ts"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: {
      PATH: process.env.PATH ?? "",
      DATABASE_URL: `postgres://fitness:${password}@[not a host/fitness`,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(code).toBe(1);
  expect(stdout + stderr).not.toContain(password);
  expect(stdout).toContain(
    "The move stopped: Fitness couldn't reach the database or photo storage.",
  );
});
