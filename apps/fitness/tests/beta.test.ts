import { afterEach, beforeEach, expect, test } from "bun:test";
import { bearer, configure, installClerkFake } from "./clerk-fake";

const fake = installClerkFake();
const { requireAgentOwner, requireOwner } = await import("../src/server/auth");
const { testFlightInvite } = await import("../src/server/config");
const { joinBeta } = await import("../src/server/beta");
const env = { ...process.env };
const newcomer = "user_syntheticnewbeta";
const email = "fitness-beta+clerk_test@example.com";
const appleInvite = "https://testflight.apple.com/join/Synthetic123";

beforeEach(() => {
  configure("postgresql://test:test@127.0.0.1:9/fitness_unit");
  fake.reset();
  fake.users.set(newcomer, { email, verified: true });
});

afterEach(() => {
  fake.users.delete(newcomer);
  for (const key of Object.keys(process.env))
    if (!(key in env)) delete process.env[key];
  Object.assign(process.env, env);
});

test("public signup grants fitness access only to accounts with a verified primary email", async () => {
  fake.browserUser = newcomer;
  const key = fake.addKey({ secret: "ak_syntheticnewbeta", subject: newcomer });
  await expect(requireOwner()).rejects.toThrow("needs an invitation");
  await expect(requireAgentOwner(bearer(key.secret))).rejects.toThrow(
    "needs an invitation",
  );

  process.env.FITNESS_PUBLIC_SIGNUP = "enabled";
  delete process.env.FITNESS_ALLOWED_EMAILS;
  expect(await requireOwner()).toBe(newcomer);
  expect(await requireAgentOwner(bearer(key.secret))).toMatchObject({
    owner: newcomer,
  });

  fake.users.set(newcomer, { email, verified: false });
  await expect(requireOwner()).rejects.toThrow("Verify your primary email");
  await expect(requireAgentOwner(bearer(key.secret))).rejects.toThrow(
    "Verify your primary email",
  );
});

test("exposes the configured TestFlight invitation after eligible sign-in only", async () => {
  process.env.FITNESS_PUBLIC_SIGNUP = "enabled";
  process.env.FITNESS_TESTFLIGHT_URL = appleInvite;
  const guest = await joinBeta();
  expect(guest.status).toBe(403);
  expect(guest.headers.get("location")).toBeNull();

  expect(testFlightInvite()).toBe(appleInvite);

  for (const invalid of [
    "",
    "http://testflight.apple.com/join/Synthetic123",
    "https://testflight.apple.com.example.org/join/Synthetic123",
    appleInvite + "?redirect=https://example.org",
  ]) {
    process.env.FITNESS_TESTFLIGHT_URL = invalid;
    const closed = await joinBeta();
    expect(closed.status).toBe(404);
    expect(closed.headers.get("location")).toBeNull();
  }
});

test("an outage while checking the account answers 503, not ineligible", async () => {
  process.env.FITNESS_PUBLIC_SIGNUP = "enabled";
  process.env.FITNESS_TESTFLIGHT_URL = appleInvite;
  fake.browserUser = newcomer;
  // The unit database is unreachable, so the deletion check fails.
  const unreachable = await joinBeta();
  expect(unreachable.status).toBe(503);
  expect(unreachable.headers.get("location")).toBeNull();
  fake.usersDown = true;
  const clerkDown = await joinBeta();
  expect(clerkDown.status).toBe(503);
  expect(clerkDown.headers.get("location")).toBeNull();
  fake.usersDown = false;
  delete process.env.DATABASE_URL;
  const unconfigured = await joinBeta();
  expect(unconfigured.status).toBe(503);
  expect(unconfigured.headers.get("retry-after")).toBe("30");
});
