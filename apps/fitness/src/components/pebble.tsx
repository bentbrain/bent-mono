import { useEffect, useRef, useState } from "react";
import type { PebbleExpression } from "@bent/fitness-contracts/pebble";
import type { createPebbleRenderer } from "@bent/fitness-contracts/pebble-live";
import neutral from "@bent/fitness-contracts/pebble-assets/pebble-default.png";
import nudge from "@bent/fitness-contracts/pebble-assets/pebble-nudge.png";
import focus from "@bent/fitness-contracts/pebble-assets/pebble-focus.png";
import rest from "@bent/fitness-contracts/pebble-assets/pebble-rest.png";
import wink from "@bent/fitness-contracts/pebble-assets/pebble-wink.png";
import celebrate from "@bent/fitness-contracts/pebble-assets/pebble-celebrate.png";

const assets = { default: neutral, nudge, focus, rest, wink, celebrate };

/** Decorative artwork. The surrounding labels carry the state and action. */
export function Pebble({
  expression = "default",
  size = 28,
  motion = false,
}: {
  expression?: PebbleExpression;
  size?: number;
  motion?: boolean;
}) {
  const image = (
    <img
      className="pebble"
      data-pebble={expression}
      src={assets[expression]}
      width={size}
      height={size}
      alt=""
    />
  );
  return motion ? (
    <LivePebble expression={expression} size={size}>
      {image}
    </LivePebble>
  ) : (
    image
  );
}

function LivePebble({
  expression,
  size,
  children,
}: {
  expression: PebbleExpression;
  size: number;
  children: React.ReactNode;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const look = useRef({ x: 0, y: 0 });
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const surface = canvas.current;
    if (!surface) return;
    const preference = matchMedia("(prefers-reduced-motion: reduce)");
    let current = 0;
    let frame: number | undefined;
    let renderer: ReturnType<typeof createPebbleRenderer> | undefined;
    let visible = true;
    let start = 0;
    let last = -Infinity;

    function pause() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
    }
    function paint(now: number) {
      frame = undefined;
      if (!renderer || !visible) return;
      if (now - last >= 30) {
        renderer.draw((now - start) / 1000, look.current);
        last = now;
      }
      frame = requestAnimationFrame(paint);
    }
    function stop() {
      current++;
      pause();
      renderer?.dispose();
      renderer = undefined;
    }
    async function startDrawing() {
      stop();
      setReady(false);
      if (preference.matches || !surface) return;
      const request = current;
      const gl = surface.getContext("webgl", { alpha: true });
      if (!gl || gl.isContextLost()) return;
      try {
        const { createPebbleRenderer } =
          await import("@bent/fitness-contracts/pebble-live");
        if (request !== current || gl.isContextLost()) return;
        renderer = createPebbleRenderer(gl, expression);
        renderer.draw(0, look.current);
        if (gl.getError() !== gl.NO_ERROR) {
          stop();
          return;
        }
      } catch {
        stop();
        return;
      }
      start = performance.now();
      last = -Infinity;
      setReady(true);
      if (visible) frame = requestAnimationFrame(paint);
    }
    function contextLost(event: Event) {
      event.preventDefault();
      stop();
      setReady(false);
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = Boolean(entry?.isIntersecting);
      if (!visible) pause();
      else if (renderer && frame === undefined)
        frame = requestAnimationFrame(paint);
    });
    observer.observe(surface);
    preference.addEventListener("change", startDrawing);
    surface.addEventListener("webglcontextlost", contextLost);
    surface.addEventListener("webglcontextrestored", startDrawing);
    void startDrawing();
    return () => {
      stop();
      observer.disconnect();
      preference.removeEventListener("change", startDrawing);
      surface.removeEventListener("webglcontextlost", contextLost);
      surface.removeEventListener("webglcontextrestored", startDrawing);
    };
  }, [expression]);

  return (
    <span className="pebble-live" style={{ width: size, height: size }}>
      <span hidden={ready}>{children}</span>
      <canvas
        ref={canvas}
        width={size * 2}
        height={size * 2}
        data-pebble-live={expression}
        aria-hidden="true"
        style={{ visibility: ready ? "visible" : "hidden" }}
        onPointerMove={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          look.current = {
            x: (2 * (event.clientX - bounds.left)) / bounds.width - 1,
            y: (2 * (event.clientY - bounds.top)) / bounds.height - 1,
          };
        }}
        onPointerLeave={() => {
          look.current = { x: 0, y: 0 };
        }}
        onPointerUp={(event) => {
          if (event.pointerType !== "mouse") look.current = { x: 0, y: 0 };
        }}
        onPointerCancel={() => {
          look.current = { x: 0, y: 0 };
        }}
      />
    </span>
  );
}
