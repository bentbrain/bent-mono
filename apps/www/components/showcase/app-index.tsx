"use client";

import { AppLinks } from "./app-links";
import { BrowserFrame, PhoneFrame } from "./device-frames";
import { apps, type AppId, type ShowcaseApp } from "@/lib/apps";
import { cn } from "@/lib/utils";
import { useEffect, useRef, useState, type PointerEvent } from "react";

const previewOffset = 40;
const viewportMargin = 16;

function appIdFromHash(hash: string): AppId | null {
  const id = decodeURIComponent(hash.slice(1));
  return apps.find((app) => app.id === id)?.id ?? null;
}

export function AppIndex() {
  const [openIds, setOpenIds] = useState<ReadonlySet<AppId>>(() => new Set());
  const [hoveredId, setHoveredId] = useState<AppId | null>(null);
  // Keeps the last preview mounted while it fades out. Nothing mounts until a
  // mouse first hovers a name, so touch visitors never load preview images.
  const [previewApp, setPreviewApp] = useState<ShowcaseApp | null>(null);
  const followerRef = useRef<HTMLDivElement>(null);
  const previewVisible = hoveredId !== null && !openIds.has(hoveredId);

  useEffect(() => {
    function openFromHash() {
      const id = appIdFromHash(window.location.hash);
      if (id) setOpenIds((current) => new Set(current).add(id));
    }
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, []);

  useEffect(() => {
    if (!previewVisible) return;
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape") setHoveredId(null);
    }
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [previewVisible]);

  function toggle(id: AppId) {
    setOpenIds((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  function showPreview(event: PointerEvent, app: ShowcaseApp) {
    if (event.pointerType !== "mouse") return;
    setHoveredId(app.id);
    setPreviewApp(app);
    positionPreview(event);
  }

  function positionPreview(event: PointerEvent) {
    const follower = followerRef.current;
    if (event.pointerType !== "mouse" || !follower) return;
    const rect = follower.getBoundingClientRect();
    // Before the first preview mounts, assume the phone frame's rendered size.
    const width = rect.width || 214;
    const height = rect.height || 434;
    const right = event.clientX + previewOffset;
    const x =
      right + width + viewportMargin <= window.innerWidth
        ? right
        : event.clientX - previewOffset - width;
    const y = Math.min(
      Math.max(event.clientY - height / 2, viewportMargin),
      window.innerHeight - height - viewportMargin,
    );
    follower.style.transform = `translate3d(${Math.max(x, viewportMargin)}px, ${y}px, 0)`;
  }

  return (
    <div
      onPointerMove={positionPreview}
      onPointerLeave={() => setHoveredId(null)}
    >
      <ol id="apps" className="scroll-mt-16 border-t border-foreground">
        {apps.map((app) => {
          const open = openIds.has(app.id);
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
                  onClick={() => toggle(app.id)}
                  onPointerEnter={(event) => showPreview(event, app)}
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
                {open ? <IndexDetails app={app} /> : null}
              </div>
            </li>
          );
        })}
      </ol>

      <div
        ref={followerRef}
        aria-hidden="true"
        className={cn(
          "pointer-events-none fixed left-0 top-0 z-30 hidden w-48 transition-opacity duration-200 lg:block",
          previewVisible ? "opacity-100" : "opacity-0",
        )}
      >
        {previewApp ? (
          <PhoneFrame
            key={previewApp.id}
            image={previewApp.mobile.image}
            alt=""
            statusBar={previewApp.mobile.statusBar}
            sizes="12rem"
            className="w-full rotate-3"
          />
        ) : null}
      </div>
    </div>
  );
}

function IndexDetails({ app }: Readonly<{ app: ShowcaseApp }>) {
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
