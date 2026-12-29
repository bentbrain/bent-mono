"use client";

import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { useEffect, useRef, type ElementType } from "react";
import { ArrowUpRight, X } from "lucide-react";
import { apps, type ShowcaseApp } from "@/lib/apps";
import { useCanvas } from "@/lib/use-canvas";
import { clearHash, useHash } from "@/lib/use-hash";
import { cn } from "@/lib/utils";
import { Contact } from "../contact";
import { AppLinks } from "./app-links";
import { BrowserFrame, PhoneFrame } from "./device-frames";

function Project({ app, Title }: { app: ShowcaseApp; Title: ElementType }) {
  return (
    <div className="@container split:h-full">
      <div className="px-5 py-8 sm:p-10 split:grid split:min-h-full split:grid-cols-2 split:grid-rows-[auto_1fr] split:gap-x-12 split:p-6 canvas:p-8 watch:p-3">
        <div>
          <Title className="pr-12 text-4xl font-semibold tracking-tighter sm:text-5xl split:pr-0 split:text-4xl watch:text-2xl">
            {app.name}
          </Title>
          <p className="mb-5 mt-3 text-sm text-muted-foreground">
            {app.access}
          </p>
          <AppLinks app={app} />
        </div>
        <div
          role="group"
          aria-label={`${app.name} screenshots`}
          tabIndex={0}
          className="my-7 flex snap-x snap-mandatory scroll-px-5 items-center gap-5 overflow-x-auto rounded-xl bg-foreground/5 p-5 focus-visible:outline-ring split:sticky split:top-6 split:col-start-2 split:row-span-2 split:row-start-1 split:my-0 split:h-[calc(100svh-4.5rem)] watch:my-4 watch:justify-center watch:p-3"
        >
          <PhoneFrame screenshot={app.mobile} />
          <BrowserFrame screenshot={app.desktop} domain={app.domain} />
        </div>
        <div className="split:mt-6">
          <p className="max-w-prose text-lg leading-relaxed tracking-tight split:text-base watch:text-base watch:leading-snug">
            {app.description}
          </p>
          <ul className="mt-6 grid gap-3 pl-5 marker:text-tangerine @xl:grid-cols-2 @xl:gap-x-10 split:grid-cols-1">
            {app.highlights.map((item) => (
              <li className="list-[square] text-sm leading-relaxed" key={item}>
                {item}
              </li>
            ))}
          </ul>
          <a
            href="#contact"
            data-ph-capture-attribute-interaction="open_contact"
            data-ph-capture-attribute-app_id={app.id}
            className="mt-8 inline-flex items-center gap-2 font-medium underline decoration-tangerine underline-offset-4 canvas:hidden"
          >
            Work with me <ArrowUpRight className="size-4.5" />
          </a>
        </div>
      </div>
    </div>
  );
}

/** Shows the selected project, or the contact form, beside the projects. */
export function PortfolioPane() {
  const hash = useHash();
  const app = apps.find((item) => item.id === hash) ?? apps[0];
  const contact = hash === "contact";
  const pane = useRef<HTMLElement>(null);

  // Selecting a project moves focus to its details, as opening the dialog does.
  // The pane is hidden in other layouts, where focus() has no effect.
  useEffect(() => {
    let frame = 0;
    function focusPane() {
      const id = location.hash.slice(1);
      if (id !== "contact" && !apps.some((item) => item.id === id)) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => pane.current?.focus());
    }
    // Following a link to the current fragment doesn't fire hashchange.
    function onClick({ target }: MouseEvent) {
      const link = target instanceof Element && target.closest("a");
      if (link && link.hash === location.hash) focusPane();
    }
    window.addEventListener("hashchange", focusPane);
    document.addEventListener("click", onClick);
    return () => {
      window.removeEventListener("hashchange", focusPane);
      document.removeEventListener("click", onClick);
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <aside
      key={hash}
      ref={pane}
      tabIndex={-1}
      aria-label={contact ? "Contact" : app.name}
      className="hidden overflow-y-auto outline-none border-l canvas:col-start-3 canvas:row-span-2 canvas:row-start-1 canvas:block"
    >
      {contact ? <Contact Title="h2" /> : <Project app={app} Title="h2" />}
    </aside>
  );
}

export function PortfolioDialog() {
  const hash = useHash();
  const canvas = useCanvas();
  const app = apps.find((item) => item.id === hash);
  const contact = hash === "contact";

  return (
    <Dialog
      open={!canvas && Boolean(app || contact)}
      onOpenChange={(open) => {
        if (!open) clearHash();
      }}
    >
      <DialogContent
        key={hash}
        initialFocus="[data-slot=dialog-close]"
        className={cn(
          "fixed inset-0 m-auto h-fit max-h-[90dvh] overflow-y-auto overscroll-contain rounded-3xl bg-background text-foreground backdrop:bg-black/45 watch:h-dvh watch:max-h-none watch:w-screen watch:max-w-none watch:rounded-none",
          contact
            ? // On a fold, the form sits on the right page, clear of the crease.
              "w-[min(92vw,30rem)] split:left-1/2 split:w-[min(calc(50vw-1.5rem),30rem)]"
            : "w-[min(94vw,66rem)] split:h-[calc(100dvh-1.5rem)] split:max-h-none split:w-[calc(100vw-1.5rem)] split:max-w-none",
        )}
      >
        <div className="sticky top-0 z-10 h-0">
          <DialogClose
            className="absolute right-3 top-3 grid size-10 place-items-center rounded-full border bg-background hover:bg-accent watch:right-2 watch:top-2"
            aria-label="Close"
            data-ph-capture-attribute-interaction={
              app ? "collapse_app" : "close_contact"
            }
            data-ph-capture-attribute-app_id={app?.id}
          >
            <X className="size-5" />
          </DialogClose>
        </div>
        {app && <Project key={app.id} app={app} Title={DialogTitle} />}
        {contact && <Contact Title={DialogTitle} />}
      </DialogContent>
    </Dialog>
  );
}
