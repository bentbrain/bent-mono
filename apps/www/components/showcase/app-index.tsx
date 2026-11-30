"use client";

import { AppLinks } from "./app-links";
import { BrowserFrame, PhoneFrame } from "./device-frames";
import { apps, type AppId, type ShowcaseApp } from "@/lib/apps";
import { cn } from "@/lib/utils";
import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

const previewOffset = 40;
const viewportMargin = 16;
const previewMaxWidth = 192;
const previewMinWidth = 96;
const previewTilt = (3 * Math.PI) / 180;
// PhoneFrame adds 8px padding on each side and a 28px status bar.
const framePadding = 16;
const frameChrome = framePadding + 28;

type Preview = Readonly<{
  app: ShowcaseApp;
  left: number;
  top: number;
  width: number;
}>;

function appIdFromHash(hash: string): AppId | null {
  let id: string;
  try {
    id = decodeURIComponent(hash.slice(1));
  } catch {
    return null;
  }
  return apps.find((app) => app.id === id)?.id ?? null;
}

/**
 * Places the tilted phone preview beside the pointer, scaled and clamped so
 * its rotated bounds stay inside the viewport.
 */
function placePreview(
  app: ShowcaseApp,
  pointerX: number,
  pointerY: number,
): Preview | null {
  const ratio = app.mobile.image.height / app.mobile.image.width;
  const cos = Math.cos(previewTilt);
  const sin = Math.sin(previewTilt);
  const frameHeight = (width: number) =>
    frameChrome + (width - framePadding) * ratio;
  // The rotated height is linear in the frame width: slope * width + base.
  const slope = ratio * cos + sin;
  const base = (frameChrome - framePadding * ratio) * cos;
  const available = window.innerHeight - 2 * viewportMargin;
  const width = Math.min(previewMaxWidth, (available - base) / slope);
  if (width < previewMinWidth) return null;

  const height = frameHeight(width);
  const boundsWidth = width * cos + height * sin;
  const boundsHeight = height * cos + width * sin;
  const right = pointerX + previewOffset;
  const boundsLeft =
    right + boundsWidth + viewportMargin <= window.innerWidth
      ? right
      : pointerX - previewOffset - boundsWidth;
  const boundsTop = Math.min(
    Math.max(pointerY - boundsHeight / 2, viewportMargin),
    window.innerHeight - boundsHeight - viewportMargin,
  );
  return {
    app,
    width,
    left: Math.max(boundsLeft, viewportMargin) + (boundsWidth - width) / 2,
    top: boundsTop + (boundsHeight - height) / 2,
  };
}

export function AppIndex() {
  const [openIds, setOpenIds] = useState<ReadonlySet<AppId>>(() => new Set());
  const [hoveredId, setHoveredId] = useState<AppId | null>(null);
  // Keeps the last preview mounted while it fades out. Nothing mounts until a
  // mouse first hovers a name, so touch visitors never load preview images.
  const [preview, setPreview] = useState<Preview | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const previewVisible =
    hoveredId !== null &&
    preview?.app.id === hoveredId &&
    !openIds.has(hoveredId);

  useEffect(() => {
    function openFromHash() {
      const id = appIdFromHash(window.location.hash);
      if (!id) return;
      setOpenIds((current) => new Set(current).add(id));
      setHoveredId((current) => (current === id ? null : current));
    }
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, []);

  const previewMounted = preview !== null;
  useEffect(() => {
    if (!previewMounted) return;
    // A resize can leave the preview outside the new viewport, so remove it
    // at once, including while it fades out.
    function unmount() {
      setHoveredId(null);
      setPreview(null);
    }
    window.addEventListener("resize", unmount);
    return () => window.removeEventListener("resize", unmount);
  }, [previewMounted]);

  useEffect(() => {
    if (!previewVisible) return;
    function hide() {
      setHoveredId(null);
    }
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape") hide();
    }
    // The preview ignores pointer events so clicks reach the names under it.
    // Its on-screen bounds still count as hovering, so the pointer can move
    // onto it; outside them, the name under the pointer decides what shows.
    function track(event: PointerEvent) {
      if (event.pointerType !== "mouse") return;
      const bounds =
        previewRef.current?.firstElementChild?.getBoundingClientRect();
      if (
        bounds &&
        event.clientX >= bounds.left &&
        event.clientX <= bounds.right &&
        event.clientY >= bounds.top &&
        event.clientY <= bounds.bottom
      )
        return;
      const row =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("[data-app-id]")
          : null;
      const app = apps.find((candidate) => candidate.id === row?.dataset.appId);
      if (!app) return hide();
      if (app.id === hoveredId) return;
      // An open row already shows its screenshots, so let the preview fade.
      if (openIds.has(app.id)) return hide();
      setHoveredId(app.id);
      setPreview(placePreview(app, event.clientX, event.clientY));
    }
    document.addEventListener("keydown", dismiss);
    document.addEventListener("pointermove", track);
    document.documentElement.addEventListener("pointerleave", hide);
    window.addEventListener("scroll", hide, { passive: true });
    return () => {
      document.removeEventListener("keydown", dismiss);
      document.removeEventListener("pointermove", track);
      document.documentElement.removeEventListener("pointerleave", hide);
      window.removeEventListener("scroll", hide);
    };
  }, [previewVisible, hoveredId, openIds]);

  function toggle(id: AppId) {
    setOpenIds((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
    // Opening or closing a row ends its hover preview; it returns only when
    // the pointer next enters a name.
    setHoveredId((current) => (current === id ? null : current));
  }

  function showPreview(event: ReactPointerEvent, app: ShowcaseApp) {
    // While a preview shows, the document pointer tracker handles changes.
    // An open row already shows its screenshots.
    if (event.pointerType !== "mouse" || previewVisible || openIds.has(app.id))
      return;
    setHoveredId(app.id);
    setPreview(placePreview(app, event.clientX, event.clientY));
  }

  return (
    <>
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
                  data-app-id={app.id}
                  data-ph-capture-attribute-interaction={
                    open ? "collapse_app" : "expand_app"
                  }
                  data-ph-capture-attribute-app_id={app.id}
                  aria-expanded={open}
                  aria-controls={panelId}
                  onClick={() => toggle(app.id)}
                  onPointerEnter={(event) => showPreview(event, app)}
                  className="group grid w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 py-5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cobalt md:grid-cols-[minmax(0,1fr)_minmax(0,20rem)_2.5rem] md:gap-x-6 md:py-8"
                >
                  <span
                    className={cn(
                      "break-words text-4xl font-semibold tracking-tighter transition-colors group-hover:text-cobalt md:text-[clamp(3rem,6.5vw,4.5rem)]",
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
                className="pb-12"
              >
                {open ? <IndexDetails app={app} /> : null}
              </div>
            </li>
          );
        })}
      </ol>

      {preview ? (
        <div
          ref={previewRef}
          aria-hidden="true"
          style={{ left: preview.left, top: preview.top, width: preview.width }}
          className={cn(
            "pointer-events-none fixed z-30 hidden transition-opacity duration-200 lg:block",
            previewVisible ? "opacity-100" : "opacity-0",
          )}
        >
          <PhoneFrame
            key={preview.app.id}
            image={preview.app.mobile.image}
            alt=""
            statusBar={preview.app.mobile.statusBar}
            sizes="12rem"
            className="w-full rotate-3"
          />
        </div>
      ) : null}
    </>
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
