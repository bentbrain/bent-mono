"use client";

import { AppLinks } from "./app-links";
import { BrowserFrame, PhoneFrame } from "./device-frames";
import { apps, type AppId } from "@/lib/apps";
import { cn } from "@/lib/utils";
import { useRef, useState, type PointerEvent } from "react";

export function AppIndex() {
  const [openId, setOpenId] = useState<AppId | null>(null);
  const [hoveredId, setHoveredId] = useState<AppId | null>(null);
  const followerRef = useRef<HTMLDivElement>(null);
  const previewId = hoveredId === openId ? null : hoveredId;

  function trackPointer(event: PointerEvent) {
    if (event.pointerType !== "mouse" || !followerRef.current) return;
    followerRef.current.style.transform = `translate3d(${event.clientX + 40}px, ${event.clientY - 180}px, 0)`;
  }

  return (
    <div onPointerMove={trackPointer} onPointerLeave={() => setHoveredId(null)}>
      <ol className="border-t border-foreground">
        {apps.map((app) => {
          const open = openId === app.id;
          const panelId = `${app.id}-details`;
          return (
            <li
              key={app.id}
              id={app.id}
              className="scroll-mt-16 border-b border-foreground"
            >
              <h2>
                <button
                  type="button"
                  id={`${app.id}-title`}
                  aria-expanded={open}
                  aria-controls={panelId}
                  onClick={() => setOpenId(open ? null : app.id)}
                  onPointerEnter={(event) => {
                    if (event.pointerType === "mouse") setHoveredId(app.id);
                  }}
                  className="group grid w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 py-5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cobalt md:grid-cols-[minmax(0,1fr)_minmax(0,20rem)_2.5rem] md:gap-x-6 md:py-8"
                >
                  <span
                    className={cn(
                      "text-4xl font-semibold tracking-tighter transition-colors group-hover:text-cobalt md:text-7xl",
                      open && "text-cobalt",
                    )}
                  >
                    {app.name}
                  </span>
                  <span className="col-start-1 row-start-2 mt-2 text-sm text-muted-foreground md:col-start-2 md:row-start-1 md:mt-0 md:self-center">
                    {app.tagline}
                    <span className="mt-1 block font-mono text-xs text-foreground">
                      {app.domain}
                    </span>
                  </span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "col-start-2 row-start-1 justify-self-end font-mono text-3xl font-light transition-transform duration-300 md:col-start-3 md:self-center md:text-4xl",
                      open && "rotate-45 text-cobalt",
                    )}
                  >
                    +
                  </span>
                </button>
              </h2>
              <div
                id={panelId}
                role="region"
                aria-labelledby={`${app.id}-title`}
                hidden={!open}
                onPointerEnter={() => setHoveredId(null)}
                className="pb-12"
              >
                {open ? <IndexDetails appId={app.id} /> : null}
              </div>
            </li>
          );
        })}
      </ol>

      <div
        ref={followerRef}
        aria-hidden="true"
        className={cn(
          "pointer-events-none fixed left-0 top-0 z-30 hidden transition-opacity duration-200 lg:block",
          previewId ? "opacity-100" : "opacity-0",
        )}
      >
        <div className="relative w-48 rotate-3">
          {apps.map((app) => (
            <PhoneFrame
              key={app.id}
              image={app.mobile.image}
              alt=""
              statusBar={app.mobile.statusBar}
              sizes="12rem"
              className={cn(
                "absolute inset-x-0 top-0 w-full transition-opacity duration-150",
                previewId === app.id ? "opacity-100" : "opacity-0",
              )}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function IndexDetails({ appId }: Readonly<{ appId: AppId }>) {
  const app = apps.find((candidate) => candidate.id === appId);
  if (!app) return null;
  return (
    <>
      <div
        role="group"
        aria-label={`${app.name} screenshots`}
        tabIndex={0}
        className="-mx-4 flex snap-x snap-mandatory scroll-px-4 items-start gap-4 overflow-x-auto px-4 pb-4 focus-visible:outline-2 focus-visible:outline-cobalt md:mx-0 md:items-end md:px-0"
      >
        <PhoneFrame
          image={app.mobile.image}
          alt={app.mobile.alt}
          statusBar={app.mobile.statusBar}
        />
        <BrowserFrame
          image={app.desktop.image}
          alt={app.desktop.alt}
          domain={app.domain}
        />
      </div>
      <div className="mt-8 grid gap-8 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div>
          <p className="max-w-prose text-lg leading-relaxed">
            {app.description}
          </p>
          <ul className="mt-6 grid gap-2 sm:grid-cols-2">
            {app.highlights.map((highlight) => (
              <li key={highlight} className="flex gap-2 text-sm">
                <span aria-hidden="true" className="text-cobalt">
                  —
                </span>
                {highlight}
              </li>
            ))}
          </ul>
        </div>
        <div className="self-start">
          <p className="font-mono text-xs text-muted-foreground">Access</p>
          <p className="mt-1">{app.access}</p>
          <AppLinks app={app} className="mt-6" />
        </div>
      </div>
    </>
  );
}
