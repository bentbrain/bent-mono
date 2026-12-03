import { useEffect, useRef, useState } from "react";
import { cn } from "@bent/ui/utils";
import { useAppearance, useThemePreference } from "../theme";
import type { KetExpression } from "@bent/fitness-contracts/ket";
import type {
  KetAppearance,
  createKetRenderer,
} from "@bent/fitness-contracts/ket-live";
import neutral from "@bent/fitness-contracts/ket-assets/ket-default.png";
import nudge from "@bent/fitness-contracts/ket-assets/ket-nudge.png";
import focus from "@bent/fitness-contracts/ket-assets/ket-focus.png";
import rest from "@bent/fitness-contracts/ket-assets/ket-rest.png";
import wink from "@bent/fitness-contracts/ket-assets/ket-wink.png";
import celebrate from "@bent/fitness-contracts/ket-assets/ket-celebrate.png";
import neutralDark from "@bent/fitness-contracts/ket-assets/ket-default-dark.png";
import nudgeDark from "@bent/fitness-contracts/ket-assets/ket-nudge-dark.png";
import focusDark from "@bent/fitness-contracts/ket-assets/ket-focus-dark.png";
import restDark from "@bent/fitness-contracts/ket-assets/ket-rest-dark.png";
import winkDark from "@bent/fitness-contracts/ket-assets/ket-wink-dark.png";
import celebrateDark from "@bent/fitness-contracts/ket-assets/ket-celebrate-dark.png";

/** Ket's sizes in pixels, each with its Tailwind size class. */
const sizes = {
  28: "size-7",
  36: "size-9",
  40: "size-10",
  48: "size-12",
  68: "size-17",
  104: "size-26",
  112: "size-28",
  148: "size-37",
};
type KetSize = keyof typeof sizes;

const assets: Record<KetAppearance, Record<KetExpression, string>> = {
  light: { default: neutral, nudge, focus, rest, wink, celebrate },
  dark: {
    default: neutralDark,
    nudge: nudgeDark,
    focus: focusDark,
    rest: restDark,
    wink: winkDark,
    celebrate: celebrateDark,
  },
};

/**
 * Decorative artwork. The surrounding labels carry the state and action.
 * Ket follows the page's light or dark appearance unless `appearance` sets
 * one, as on the ink header.
 */
export function Ket({
  expression = "default",
  size = 28,
  motion = false,
  continuous = false,
  appearance: fixed,
  className,
}: {
  expression?: KetExpression;
  size?: KetSize;
  motion?: boolean;
  continuous?: boolean;
  appearance?: KetAppearance;
  className?: string;
}) {
  const theme = useThemePreference();
  const shown = useAppearance();
  const set = fixed ?? (theme === "system" ? undefined : theme);
  const appearance = set ?? shown;
  // The root box carries the size, the slot and any class override. Inside
  // the animated wrapper, the still artwork fills the same box as the canvas.
  const root = cn(
    "ket inline-block flex-none align-middle",
    sizes[size],
    className,
  );
  const fill = "block size-full";
  const img = (
    <img
      data-slot={motion || !set ? "ket-image" : "ket"}
      className={motion ? cn("ket", fill) : set ? root : fill}
      data-ket={expression}
      src={assets[set ?? "light"][expression]}
      width={size}
      height={size}
      alt=""
    />
  );
  // Following the device, the browser picks the artwork before the page runs.
  const image = set ? (
    img
  ) : (
    <picture
      data-slot={motion ? "ket-picture" : "ket"}
      className={motion ? fill : root}
    >
      <source
        media="(prefers-color-scheme: dark)"
        srcSet={assets.dark[expression]}
      />
      {img}
    </picture>
  );
  return motion ? (
    <LiveKet
      expression={expression}
      size={size}
      continuous={continuous}
      appearance={appearance}
      className={className}
    >
      {image}
    </LiveKet>
  ) : (
    image
  );
}

function LiveKet({
  expression,
  size,
  continuous,
  appearance,
  className,
  children,
}: {
  expression: KetExpression;
  size: KetSize;
  continuous: boolean;
  appearance: KetAppearance;
  className?: string;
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
    let renderer: ReturnType<typeof createKetRenderer> | undefined;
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
        const { createKetRenderer } =
          await import("@bent/fitness-contracts/ket-live");
        if (request !== current || gl.isContextLost()) return;
        renderer = createKetRenderer(gl, expression, {
          continuous,
          appearance,
        });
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
  }, [expression, continuous, appearance]);

  return (
    <span
      data-slot="ket"
      className={cn(
        "ket-live relative inline-flex flex-none [&>canvas]:absolute [&>canvas]:inset-0 [&>canvas]:size-full [&>canvas]:touch-pan-y",
        sizes[size],
        className,
      )}
    >
      <span hidden={ready} className="absolute inset-0">
        {children}
      </span>
      <canvas
        ref={canvas}
        data-slot="ket-animation"
        width={size * 2}
        height={size * 2}
        data-ket-live={expression}
        aria-hidden="true"
        className={ready ? "visible" : "invisible"}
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
