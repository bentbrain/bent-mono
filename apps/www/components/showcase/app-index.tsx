"use client";

import { Toggle } from "@bent/ui/sdk/button";
import { ToggleGroup } from "@ui-sdk/react/toggle";
import { useState } from "react";
import { ArrowUpRight, LayoutGrid, List } from "lucide-react";
import { apps } from "@/lib/apps";
import { cn } from "@/lib/utils";
import { Cover } from "./cover";

export function AppIndex() {
  const [grid, setGrid] = useState(true);

  return (
    <section
      id="apps"
      aria-labelledby="work-title"
      className="scroll-mt-5 border-t"
    >
      <div className="flex items-center justify-between py-6 md:py-8">
        <h2
          id="work-title"
          className="text-[1.75rem] font-semibold leading-none tracking-[-0.055em] sm:text-4xl"
        >
          Selected work{" "}
          <sup className="ml-0.5 align-super font-mono text-sm font-normal tracking-normal text-muted-foreground">
            ({apps.length})
          </sup>
        </h2>
        <ToggleGroup
          value={[grid ? "Grid" : "List"]}
          deselectable={false}
          onValueChange={([view]) => setGrid(view === "Grid")}
          aria-label="Project view"
          className="flex gap-0.5 rounded-full bg-foreground/[0.06] p-1"
        >
          {[
            { label: "Grid", Icon: LayoutGrid },
            { label: "List", Icon: List },
          ].map(({ label, Icon }) => (
            <Toggle
              key={label}
              aria-label={label + " view"}
              title={label + " view"}
              value={label}
              className="grid h-8 w-10 place-items-center rounded-full text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
            >
              <Icon size={18} />
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      <ol
        className={cn(
          grid
            ? "grid gap-x-6 gap-y-9 md:grid-cols-2 md:gap-y-12 lg:grid-cols-3"
            : "divide-y border-y",
        )}
      >
        {apps.map((app) => (
          <li key={app.id}>
            <a
              href={`#${app.id}`}
              aria-haspopup="dialog"
              data-ph-capture-attribute-interaction="expand_app"
              data-ph-capture-attribute-app_id={app.id}
              className={cn(
                "group block",
                !grid && "flex items-center gap-5 py-5",
              )}
            >
              {grid && <Cover app={app} />}
              <div
                className={cn(
                  "flex flex-1 items-center justify-between gap-4",
                  grid && "mt-4",
                )}
              >
                <div
                  className={cn(
                    !grid &&
                      "grid w-full gap-x-4 md:grid-cols-[32%_1fr] md:items-center",
                  )}
                >
                  <h3 className="text-2xl font-semibold tracking-[-0.045em]">
                    {app.name}
                  </h3>
                  <p className="mt-1 text-[15px] leading-relaxed tracking-tight text-muted-foreground">
                    {app.tagline}
                  </p>
                </div>
                <span className="grid size-10 shrink-0 place-items-center rounded-full border transition-colors group-hover:border-tangerine group-hover:bg-tangerine group-hover:text-black">
                  <ArrowUpRight size={20} />
                </span>
              </div>
            </a>
          </li>
        ))}
      </ol>
    </section>
  );
}
