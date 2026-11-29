import { createPebbleRenderer } from "../../../packages/fitness-contracts/src/pebble-live";
import type { PebbleGeometry } from "../../../packages/fitness-contracts/src/pebble-live";
import type { PebbleExpression } from "../../../packages/fitness-contracts/src/pebble";

const expressions: PebbleExpression[] = [
  "default",
  "nudge",
  "focus",
  "wink",
  "rest",
  "celebrate",
];
const samples = [
  { time: 0, x: 0, y: 0 },
  { time: 0.95, x: 1, y: -1 },
  { time: 1.51, x: 0, y: 0 },
  { time: 1.56, x: 0, y: 0 },
  { time: 3, x: -1, y: 1 },
];

function seededRandom() {
  let state = 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function benchmarkPebble(
  reference: PebbleGeometry,
  candidates: Record<string, PebbleGeometry>,
) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("webgl", {
    alpha: true,
    preserveDrawingBuffer: true,
  });
  if (!context) throw new Error("WebGL is required to qualify the asset.");
  const gl = context;

  function capture(geometry: PebbleGeometry) {
    const frames: Uint8Array[] = [];
    for (const size of [128, 296]) {
      canvas.width = size;
      canvas.height = size;
      for (const expression of expressions) {
        const renderer = createPebbleRenderer(
          gl,
          expression,
          geometry,
          seededRandom(),
        );
        try {
          for (const { time, x, y } of samples) {
            const pixels = new Uint8Array(size * size * 4);
            for (let settle = 0; settle < 3; settle++)
              renderer.draw(time, { x, y });
            gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            if (!pixels.some((value, i) => i % 4 === 3 && value === 255)) {
              throw new Error("A frame did not render Pebble.");
            }
            frames.push(pixels);
          }
        } finally {
          renderer.dispose();
        }
      }
    }
    return frames;
  }

  function frameTime(geometry: PebbleGeometry) {
    canvas.width = canvas.height = 296;
    const renderer = createPebbleRenderer(
      gl,
      "default",
      geometry,
      seededRandom(),
    );
    try {
      const pixel = new Uint8Array(4);
      function render(frame: number) {
        renderer.draw(frame / 30, { x: 0, y: 0 });
        // Read a pixel so the timing includes rasterization and driver readback.
        gl.readPixels(148, 148, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      }
      for (let frame = 0; frame < 20; frame++) render(frame);
      const timings = [];
      for (let trial = 0; trial < 3; trial++) {
        const start = performance.now();
        for (let frame = 0; frame < 60; frame++) render(frame);
        timings.push((performance.now() - start) / 60);
      }
      return timings.sort((a, b) => a - b)[1];
    } finally {
      renderer.dispose();
    }
  }

  const original = capture(reference);
  return Object.entries(candidates).map(([name, candidate]) => {
    const frames = name === "reference" ? original : capture(candidate);
    let changedPixels = 0;
    for (const [index, frame] of frames.entries()) {
      const baseline = original[index];
      if (!baseline) throw new Error("Missing reference frame.");
      for (let pixel = 0; pixel < frame.length; pixel += 4) {
        if (
          frame[pixel] !== baseline[pixel] ||
          frame[pixel + 1] !== baseline[pixel + 1] ||
          frame[pixel + 2] !== baseline[pixel + 2] ||
          frame[pixel + 3] !== baseline[pixel + 3]
        ) {
          changedPixels++;
        }
      }
    }
    return {
      name,
      vertices: candidate.body.positions.length / 3,
      triangles: candidate.body.indices.length / 3,
      bytes: JSON.stringify(candidate).length,
      frames: frames.length,
      changedPixels,
      frameMs: frameTime(candidate),
    };
  });
}

Object.assign(window, { benchmarkPebble });
