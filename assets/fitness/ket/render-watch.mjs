/**
 * Render the Watch animation from the shared 3D mesh.
 * From the repository root: bun assets/fitness/ket/render-watch.mjs
 * Requires Playwright Chromium.
 */
import { chromium } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const meshDirectory = new URL(
  "../../../packages/fitness-contracts/",
  import.meta.url,
);
const bundle = await Bun.build({
  entrypoints: [fileURLToPath(new URL("src/ket-live.ts", meshDirectory))],
  target: "browser",
  minify: true,
});
if (!bundle.success || !bundle.outputs[0])
  throw Error("Ket could not be bundled.");

const browser = await chromium.launch({
  channel: "chromium",
  args: [
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
  ],
});
try {
  const page = await browser.newPage();
  const strips = await page.evaluate(
    async (moduleSource) => {
      const url = URL.createObjectURL(
        new Blob([moduleSource], { type: "text/javascript" }),
      );
      const { createKetRenderer } = await import(url);
      URL.revokeObjectURL(url);

      // WatchKet plays these frames forwards and then in reverse for a smooth loop.
      const columns = 8;
      const rows = 4;
      const framesPerSecond = 16;
      const size = 104;
      const frame = Object.assign(document.createElement("canvas"), {
        width: size,
        height: size,
      });
      const gl = frame.getContext("webgl", {
        alpha: true,
        preserveDrawingBuffer: true,
      });
      const sheet = Object.assign(document.createElement("canvas"), {
        width: columns * size,
        height: rows * size,
      });
      const canvas = sheet.getContext("2d");
      if (!gl || !canvas) throw Error("Ket needs WebGL and Canvas to render.");

      return ["default", "nudge", "focus", "rest", "wink", "celebrate"].map(
        (expression) => {
          const model = createKetRenderer(gl, expression, {
            random: () => 0.3,
            appearance: "dark",
          });
          try {
            canvas.clearRect(0, 0, sheet.width, sheet.height);
            for (let index = 0; index < columns * rows; index++) {
              model.draw(index / framesPerSecond, { x: 0, y: 0 });
              canvas.drawImage(
                frame,
                (index % columns) * size,
                Math.floor(index / columns) * size,
              );
            }
            return [expression, sheet.toDataURL("image/png").split(",")[1]];
          } finally {
            model.dispose();
          }
        },
      );
    },
    await bundle.outputs[0].text(),
  );

  for (const [expression, png] of strips) {
    await writeFile(
      new URL(`assets/ket/ket-${expression}-watch.png`, meshDirectory),
      Buffer.from(png, "base64"),
    );
  }
} finally {
  await browser.close();
}
