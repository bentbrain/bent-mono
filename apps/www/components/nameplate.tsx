"use client";

import { Toggle } from "@bent/ui/sdk/button";
import { useState } from "react";
import { cn } from "@/lib/utils";

// Each pixel letter sits within its typeset counterpart's width.
const glyphs: Record<string, string> = {
  L: "M0 0h3v9h5v3H0Z",
  i: "M0 0h3v3H0ZM0 4h3v8H0Z",
  a: "M1 4h6v1h1v7H1v-1H0V8h1V7h4V6H1Zm2 5v1h2V9Z",
  m: "M0 4h5v1h2V4h4v1h1v7H9V7H7v5H5V7H3v5H0Z",
  C: "M2 0h6v1h1v1h1v2H7V3H3v6h4V8h3v2H9v1H8v1H2v-1H1v-1H0V2h1V1h1Z",
  u: "M0 4h3v5h2V4h3v8H1v-1H0Z",
  l: "M0 0h3v12H0Z",
  e: "M1 4h6v1h1v4H3v1h4v2H1v-1H0V5h1Zm2 2v1h2V6Z",
  n: "M0 4h7v1h1v7H5V7H3v5H0Z",
};

function Star({ pixel }: { pixel: boolean }) {
  return (
    <svg
      viewBox="-50 -50 100 100"
      aria-hidden="true"
      className={cn(
        "size-[.71em] shrink-0 self-center fill-tangerine motion-safe:transition-transform motion-safe:duration-500",
        pixel && "rotate-45",
      )}
    >
      {Array.from({ length: 6 }, (_, i) => (
        <rect
          key={i}
          width="12"
          height="100"
          x="-6"
          y="-50"
          transform={`rotate(${i * 30})`}
        />
      ))}
    </svg>
  );
}

export function Nameplate() {
  const [pixel, setPixel] = useState(false);
  return (
    <h1 className="[container-type:inline-size]" aria-label="Liam Cullen">
      <Toggle
        aria-label="Toggle pixel lettering for Liam Cullen"
        pressed={pixel}
        onPressedChange={setPixel}
        className="flex w-full flex-col items-start text-[32.5cqw] font-bold leading-[.89] tracking-[-.065em] sm:flex-row sm:items-center sm:justify-between sm:text-[16.1cqw]"
      >
        {["Liam", "Cullen"].map((word) => (
          <span key={word} aria-hidden="true" className="-ml-[.06em] flex">
            {[...word].map((letter, index) => {
              const narrow = letter === "i" || letter === "l";
              return (
                <span key={index} className="group relative block">
                  <span
                    className={cn(
                      "block",
                      pixel ? "invisible" : "group-hover:invisible",
                    )}
                  >
                    {letter}
                  </span>
                  <svg
                    viewBox={`0 0 ${narrow ? 3 : letter === "m" ? 12 : letter === "C" ? 10 : 8} 12`}
                    preserveAspectRatio="none"
                    className={cn(
                      "absolute left-[.055em] top-[.092em] h-[.72em] w-[91%] fill-tangerine",
                      narrow && "w-[76%]",
                      !pixel && "invisible group-hover:visible",
                    )}
                  >
                    <path d={glyphs[letter]} fillRule="evenodd" />
                  </svg>
                </span>
              );
            })}
            {word === "Liam" && (
              <span className="ml-[.12em] flex sm:hidden">
                <Star pixel={pixel} />
              </span>
            )}
          </span>
        ))}
        <span className="hidden sm:block">
          <Star pixel={pixel} />
        </span>
      </Toggle>
    </h1>
  );
}
