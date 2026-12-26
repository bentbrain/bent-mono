// Drives the signer's pages in Chrome with a virtual passkey. The Go test TestInBrowser starts the
// signer and runs this script. Set SCREENSHOT_DIR to keep pictures of each page.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { chromium } from "playwright";

const { CONTROL_URL, SCREENSHOT_DIR, SIGNER_URL } = process.env;
const channel = process.env.SIGNER_CHROME_CHANNEL ?? "chromium";
const views = [
  { name: "phone", viewport: { width: 375, height: 740 }, isMobile: true },
  { name: "desktop", viewport: { width: 1280, height: 860 }, isMobile: false },
];

async function control(path, body) {
  const response = await fetch(`${CONTROL_URL}${path}`, {
    method: path === "/sent" ? "GET" : "POST",
    body: body && JSON.stringify(body),
  });
  assert.equal(
    response.status,
    200,
    `${path}: ${await response.clone().text()}`,
  );
  return response.json();
}

async function ask(action, mode = "off") {
  const { request } = await control("/request", { action, mode });
  assert.equal(request.state, "pending");
  return request;
}

async function sent() {
  return (await control("/sent")).sent;
}

async function check(page, view, name) {
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  assert.equal(wide, false, `${name} scrolls sideways at ${view.name} width`);
  const small = await page.$$eval("button, a.button, input", (items) =>
    items
      .filter((item) => item.getBoundingClientRect().height < 44)
      .map((item) => item.textContent),
  );
  assert.deepEqual(small, [], `${name} has small controls`);
  if (SCREENSHOT_DIR) {
    await page.screenshot({
      path: join(SCREENSHOT_DIR, `signer-${name}-${view.name}.png`),
      fullPage: true,
    });
  }
}

const heading = (page, text) =>
  page.getByRole("heading", { level: 1, name: text }).waitFor();

// Presses Tab until the named control has focus.
async function tabTo(page, name) {
  for (let presses = 0; presses < 8; presses += 1) {
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => ({
      text: document.activeElement?.textContent?.trim(),
      outline: getComputedStyle(document.activeElement).outlineStyle,
    }));
    if (focused.text === name) {
      assert.notEqual(focused.outline, "none", `${name} shows no focus ring`);
      return;
    }
  }
  assert.fail(`Tab never reached ${name}`);
}

async function visit(browser, view) {
  const context = await browser.newContext({
    viewport: view.viewport,
    isMobile: view.isMobile,
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  const devtools = await context.newCDPSession(page);
  await devtools.send("WebAuthn.enable");
  const { authenticatorId } = await devtools.send(
    "WebAuthn.addVirtualAuthenticator",
    {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    },
  );
  const setVerified = (isUserVerified) =>
    devtools.send("WebAuthn.setUserVerified", {
      authenticatorId,
      isUserVerified,
    });

  // Enrol by keyboard.
  const { code } = await control("/code");
  await page.goto(`${SIGNER_URL}/enroll`);
  await check(page, view, "enrol");
  await page.keyboard.press("Tab");
  await page.keyboard.type(code);
  await page.keyboard.press("Tab");
  await page.keyboard.type(`${view.name} passkey`);
  await page.keyboard.press("Enter");
  await page.getByText("Passkey added.").waitFor();

  // Approve a temperature by keyboard.
  let before = await sent();
  const warm = await ask("set_cabin_temperature");
  await page.goto(warm.approvalUrl);
  await heading(page, "Approve this change?");
  await page.getByText(/^In \d:\d\d$/).waitFor();
  await check(page, view, "approve-temperature");
  await tabTo(page, "Approve with passkey");
  await page.keyboard.press("Enter");
  await heading(page, "The car accepted the change");
  await check(page, view, "temperature-accepted");
  assert.equal(await sent(), before + 1);

  // Pet Mode that replaces Camp Mode. A person who fails verification can try again.
  before = await sent();
  const pet = await ask("turn_on_pet_mode", "camp");
  await page.goto(pet.approvalUrl);
  await page
    .getByText("Camp Mode is on now. Pet Mode will replace it.")
    .waitFor();
  await check(page, view, "approve-pet-mode");
  await setVerified(false);
  await page.getByRole("button", { name: "Approve with passkey" }).click();
  await page.getByText("The passkey was not used. Try again.").waitFor();
  assert.equal(await sent(), before);
  await check(page, view, "passkey-refused");
  await setVerified(true);
  await page.getByRole("button", { name: "Approve with passkey" }).click();
  await heading(page, "The car accepted the change");
  await page.getByText("check that Pet Mode is on").waitFor();
  await check(page, view, "pet-mode-accepted");
  assert.equal(await sent(), before + 1);

  // Deny by keyboard.
  const unwanted = await ask("set_cabin_temperature");
  await page.goto(unwanted.approvalUrl);
  await tabTo(page, "Deny");
  await page.keyboard.press("Enter");
  await heading(page, "Denied");
  await check(page, view, "denied");
  assert.equal(await sent(), before + 1);

  // Lose the car's answer, then clear it.
  const lost = await ask("set_cabin_temperature");
  await control("/lose-answers");
  await page.goto(lost.approvalUrl);
  await page.getByRole("button", { name: "Approve with passkey" }).click();
  await heading(page, "The result is unknown");
  await check(page, view, "unknown");
  await page.getByRole("link", { name: "I have checked the car" }).click();
  await heading(page, "Have you checked the car?");
  await check(page, view, "clear");
  await page.getByRole("button", { name: "I checked the car" }).click();
  await heading(page, "Nothing to clear");

  assert.deepEqual(problems, []);
  await context.close();
  console.log(`${view.name}: passed`);
}

if (SCREENSHOT_DIR) await mkdir(SCREENSHOT_DIR, { recursive: true });
const browser = await chromium.launch({ channel });
try {
  for (const view of views) await visit(browser, view);
} finally {
  await browser.close();
}
