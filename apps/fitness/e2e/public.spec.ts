import { expect, test } from "@playwright/test";
import { catalogue } from "@bent/fitness-contracts/catalogue";
import {
  guideIllustrated,
  guideImagePath,
  guidePicturesUrl,
  guideThumbPath,
} from "@bent/fitness-contracts/guides";
import { serveGuidePictures } from "./guide-pictures";

// Exercise WebGL on the local test pages even on runners without a GPU.
test.use({
  launchOptions: {
    args: [
      "--use-gl=angle",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
    ],
  },
});
test.beforeEach(({ context }) => serveGuidePictures(context));

test("fails closed without provider configuration and serves installation assets", async ({
  page,
  request,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Account services need setup." }),
  ).toBeVisible();
  expect(
    (
      await request.get("/api/photos/00000000-0000-4000-8000-000000000001")
    ).status(),
  ).toBe(403);
  const healthImport = await request.post("/api/health/import", {
    data: { data: { metrics: [] } },
  });
  expect(healthImport.status()).toBe(401);
  expect(healthImport.headers()["cache-control"]).toContain("no-store");
  const manifest = await request.get("/manifest.webmanifest");
  expect(manifest.ok()).toBe(true);
  expect(await manifest.json()).toMatchObject({
    display: "standalone",
    icons: expect.arrayContaining([
      expect.objectContaining({ src: "/icon-192.png", sizes: "192x192" }),
      expect.objectContaining({ src: "/icon-512.png", sizes: "512x512" }),
    ]),
  });
  const mascot = page.locator("[data-ket=default]");
  await expect(mascot).toBeVisible();
  await expect
    .poll(() =>
      mascot.evaluate(
        (image) => image instanceof HTMLImageElement && image.naturalWidth,
      ),
    )
    .toBe(128);
  const artwork = await mascot.evaluate((image) => {
    if (!(image instanceof HTMLImageElement)) return null;
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let voltFacePixels = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (
        Math.abs((data[index] ?? 0) - 200) <= 2 &&
        Math.abs((data[index + 1] ?? 0) - 245) <= 2 &&
        Math.abs((data[index + 2] ?? 0) - 59) <= 2 &&
        data[index + 3] === 255
      ) {
        voltFacePixels++;
      }
    }
    return { cornerAlpha: data[3], voltFacePixels };
  });
  expect(artwork?.cornerAlpha).toBe(0);
  expect(artwork?.voltFacePixels).toBeGreaterThan(0);
  const liveKet = page.locator("canvas[data-ket-live=default]");
  await expect(liveKet).toBeHidden();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const supportsWebGL = await liveKet.evaluate(
    (canvas) =>
      canvas instanceof HTMLCanvasElement &&
      Boolean(canvas.getContext("webgl")),
  );
  if (supportsWebGL) {
    await expect(liveKet).toBeVisible();
    await expect(mascot).toBeHidden();
  } else {
    await expect(liveKet).toBeHidden();
    await expect(mascot).toBeVisible();
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(liveKet).toBeHidden();
  await expect(mascot).toBeVisible();
  for (const src of [
    "/favicon-32x32.png",
    "/apple-touch-icon.png",
    "/icon-192.png",
    "/icon-512.png",
  ]) {
    const response = await request.get(src);
    expect(response.ok()).toBe(true);
    expect(response.headers()["content-type"]).toContain("image/png");
  }
  const favicon = await request.get("/favicon.ico");
  expect(favicon.ok()).toBe(true);
});

test.describe("Ket rendering fallback", () => {
  test("keeps the still when WebGL fails its first draw", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.addInitScript(() => {
      const gl = WebGLRenderingContext.prototype;
      const draw = gl.drawElements;
      const deleteProgram = gl.deleteProgram;
      gl.drawElements = function (...args) {
        document.documentElement.dataset.ketDrawAttempted = "true";
        this.bindBuffer(this.ELEMENT_ARRAY_BUFFER, null);
        draw.apply(this, args);
      };
      gl.deleteProgram = function (program) {
        deleteProgram.call(this, program);
        document.documentElement.dataset.ketProgramReleased = String(
          program !== null && !this.isProgram(program),
        );
      };
    });
    await page.goto("/");
    const root = page.locator("html");
    await expect(root).toHaveAttribute("data-ket-draw-attempted", "true");
    await expect(root).toHaveAttribute("data-ket-program-released", "true");
    await expect(page.locator("canvas[data-ket-live=default]")).toBeHidden();
    await expect(page.locator("[data-ket=default]")).toBeVisible();
  });

  test("releases the program and both shaders when fragment compilation fails", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.addInitScript(() => {
      const gl = WebGLRenderingContext.prototype;
      const shaderSource = gl.shaderSource;
      const deleteShader = gl.deleteShader;
      const deleteProgram = gl.deleteProgram;
      gl.shaderSource = function (shader, source) {
        const fragment =
          this.getShaderParameter(shader, this.SHADER_TYPE) ===
          this.FRAGMENT_SHADER;
        shaderSource.call(this, shader, fragment ? "invalid GLSL" : source);
      };
      gl.deleteShader = function (shader) {
        deleteShader.call(this, shader);
        const flags = document.documentElement.dataset;
        flags.ketShadersDeleted = String(
          Number(flags.ketShadersDeleted ?? 0) + 1,
        );
      };
      gl.deleteProgram = function (program) {
        deleteProgram.call(this, program);
        document.documentElement.dataset.ketProgramDeleted = "true";
      };
    });
    await page.goto("/");
    const root = page.locator("html");
    await expect(root).toHaveAttribute("data-ket-program-deleted", "true");
    await expect(root).toHaveAttribute("data-ket-shaders-deleted", "2");
    await expect(page.locator("[data-ket=default]")).toBeVisible();
  });
});

test("serves the privacy policy without provider configuration", async ({
  page,
}) => {
  const response = await page.goto("/privacy");
  expect(response?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { name: "bent Fitness privacy" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Disconnect or delete" }),
  ).toBeVisible();
  await expect(page).toHaveTitle("Privacy · bent Fitness · bent.build");
  // Only Settings' sign-out deletes the iPhone's copy, as the app says.
  await expect(
    page.getByText("Signing out from the app's Settings deletes"),
  ).toBeVisible();
  await expect(
    page.getByText(
      "If your account doesn't open, Sign out on that screen ends the sign-in and leaves that copy on the iPhone; sign in and sign out from Settings to remove it.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText(
      "When Fitness has been updated and the app asks you to update it, install the current version first, then sign in and sign out from Settings to remove the copy.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Account services need setup." }),
  ).toHaveCount(0);
});

test("renders the light or dark appearance on the server from the Appearance cookie", async ({
  browser,
  baseURL,
}) => {
  const background = async (scheme: "light" | "dark", cookie?: string) => {
    const context = await browser.newContext({ colorScheme: scheme });
    if (cookie)
      await context.addCookies([
        { name: "fitness-theme", value: cookie, url: baseURL ?? "" },
      ]);
    const page = await context.newPage();
    const response = await page.goto("/privacy");
    const html = (await response?.text()) ?? "";
    const color = await page.evaluate(
      () => getComputedStyle(document.body).backgroundColor,
    );
    const themeColors = await page
      .locator('meta[name="theme-color"]')
      .evaluateAll((metas) =>
        metas.map((meta) => meta.getAttribute("content")),
      );
    await context.close();
    return { html, color, themeColors };
  };
  // System: the device's setting picks the colours, and the server adds no class.
  const systemDark = await background("dark");
  expect(systemDark.html).toMatch(/<html lang="en">/);
  expect(systemDark.color).toBe("rgb(11, 12, 9)");
  expect(systemDark.themeColors).toEqual(["#141612", "#1c2016"]);
  expect((await background("light")).color).toBe("rgb(244, 244, 240)");
  // A saved choice wins over the device, in the server's HTML.
  const dark = await background("light", "dark");
  expect(dark.html).toMatch(/<html lang="en" class="dark">/);
  expect(dark.color).toBe("rgb(11, 12, 9)");
  expect(dark.themeColors).toEqual(["#1c2016", "#1c2016"]);
  const light = await background("dark", "light");
  expect(light.html).toMatch(/<html lang="en" class="light">/);
  expect(light.color).toBe("rgb(244, 244, 240)");
  // Anything else follows the device.
  expect((await background("dark", "sepia")).html).toMatch(/<html lang="en">/);
});

test("keeps iPhone sync routes closed without provider configuration", async ({
  request,
}, testInfo) => {
  // Server-side only, and each server allows a small burst of device-route
  // requests, so one browser project covers it.
  test.skip(testInfo.project.name !== "mobile");
  const ready = await request.get("/api/health/devices/ready");
  expect(ready.status()).toBe(503);
  expect(ready.headers()["cache-control"]).toContain("no-store");
  expect(await ready.json()).toMatchObject({ code: "enrollment_unavailable" });
  const bearerless: Record<string, string> = {};
  for (const headers of [
    bearerless,
    { Authorization: "Bearer oat_synthetic" },
  ]) {
    const enroll = await request.post("/api/health/devices", {
      headers,
      data: { installationId: crypto.randomUUID(), deviceName: "iPhone" },
    });
    expect(enroll.status()).toBe(503);
    expect(enroll.headers()["cache-control"]).toContain("no-store");
    expect(await enroll.json()).toMatchObject({
      code: "enrollment_unavailable",
    });
  }
  const disconnect = await request.delete("/api/health/devices/current", {
    headers: { Authorization: "Bearer ak_synthetic" },
  });
  expect(disconnect.status()).toBe(503);
  expect(await disconnect.json()).toMatchObject({ code: "auth_unavailable" });
  const healthImport = await request.post("/api/health/import", {
    headers: { Authorization: "Bearer ak_synthetic" },
    data: { data: { metrics: [] } },
  });
  expect(healthImport.status()).toBe(401);
  expect(await healthImport.json()).toMatchObject({ code: "unauthorized" });
});

test("lists every catalogue exercise's illustration and thumbnail", async ({
  page,
  request,
}) => {
  const illustrated = catalogue.filter((entry) => guideIllustrated(entry.id));
  expect(illustrated.length).toBeGreaterThan(0);
  // Released builds read the manifest from the site; current builds load
  // the AVIF copies it lists from the asset bucket.
  const manifest = await request.get("/exercise-guides/manifest.json");
  expect(manifest.status()).toBe(200);
  const { encoded } = (await manifest.json()) as {
    encoded: Record<string, string>;
  };
  for (const { id } of catalogue) {
    const sheet = guideImagePath(id);
    const thumbnail = guideThumbPath(id);
    expect({
      id,
      sheet: Boolean(sheet),
      thumbnail: Boolean(thumbnail),
    }).toEqual({
      id,
      sheet: guideIllustrated(id),
      thumbnail: guideIllustrated(id),
    });
    if (!sheet || !thumbnail) continue;
    for (const url of [sheet, thumbnail]) {
      expect(url.startsWith(guidePicturesUrl)).toBe(true);
      expect(url.endsWith(".avif")).toBe(true);
      expect(encoded[url.slice(guidePicturesUrl.length)]).toMatch(
        /^[0-9a-f]{64}$/,
      );
    }
  }
  // The browser decodes AVIF from the bucket's URLs.
  await page.goto("/privacy");
  const loaded = await page.evaluate(
    (src) =>
      new Promise<number>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image.naturalWidth);
        image.onerror = () => reject(new Error(`${src} didn't load`));
        image.src = src;
      }),
    guideImagePath(illustrated[0]?.id ?? "") ?? "",
  );
  expect(loaded).toBe(2);
});
