"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, X } from "lucide-react";
import { apps, type ShowcaseApp } from "@/lib/apps";
import { cn } from "@/lib/utils";
import { Contact } from "../contact";
import { AppLinks } from "./app-links";
import { BrowserFrame, PhoneFrame } from "./device-frames";

function Project({ app }: { app: ShowcaseApp }) {
  return (
    <div className="px-5 py-8 sm:p-10">
      <h2
        id="project-title"
        className="pr-12 text-4xl font-semibold tracking-tighter sm:text-5xl"
      >
        {app.name}
      </h2>
      <p className="mb-5 mt-3 text-sm text-muted-foreground">{app.access}</p>
      <AppLinks app={app} />
      <div
        role="group"
        aria-label={`${app.name} screenshots`}
        tabIndex={0}
        className="my-7 flex snap-x snap-mandatory scroll-px-5 items-center gap-5 overflow-x-auto rounded-xl bg-foreground/5 p-5 focus-visible:outline-ring"
      >
        <PhoneFrame screenshot={app.mobile} />
        <BrowserFrame screenshot={app.desktop} domain={app.domain} />
      </div>
      <p className="max-w-prose text-lg leading-relaxed tracking-tight">
        {app.description}
      </p>
      <ul className="mt-6 grid gap-3 pl-5 marker:text-tangerine sm:grid-cols-2 sm:gap-x-10">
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
        className="mt-8 inline-flex items-center gap-2 font-medium underline decoration-tangerine underline-offset-4"
      >
        Work with me <ArrowUpRight size={18} />
      </a>
    </div>
  );
}

export function PortfolioDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [hash, setHash] = useState("");
  const app = apps.find((item) => item.id === hash);
  const contact = hash === "contact";

  useEffect(() => {
    function sync() {
      try {
        setHash(decodeURIComponent(location.hash.slice(1)));
      } catch {
        setHash("");
      }
    }
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  useEffect(() => {
    const panel = dialog.current;
    if (!panel) return;
    if (contact || app) {
      panel.showModal();
      panel.scrollTop = 0;
      panel.querySelector("button")?.focus();
    } else {
      panel.close();
    }
  }, [contact, app]);

  function close() {
    history.replaceState(
      history.state,
      "",
      location.pathname + location.search,
    );
    setHash("");
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby={contact ? "contact-title" : "project-title"}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      className={cn(
        "fixed inset-0 m-auto max-h-[90dvh] overflow-y-auto overscroll-contain rounded-3xl bg-background text-foreground backdrop:bg-black/45",
        contact ? "w-[min(92vw,30rem)]" : "w-[min(94vw,66rem)]",
      )}
    >
      <div className="sticky top-0 z-10 h-0">
        <button
          className="absolute right-3 top-3 grid size-10 place-items-center rounded-full border bg-background hover:bg-accent"
          onClick={close}
          aria-label="Close"
          data-ph-capture-attribute-interaction={
            app ? "collapse_app" : "close_contact"
          }
          data-ph-capture-attribute-app_id={app?.id}
        >
          <X size={20} />
        </button>
      </div>
      {app && <Project key={app.id} app={app} />}
      {contact && <Contact />}
    </dialog>
  );
}
