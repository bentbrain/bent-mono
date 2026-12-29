"use client";

import { Toggle } from "@bent/ui/sdk/button";
import { ToggleGroup } from "@ui-sdk/react/toggle";
import { useState, type ReactNode } from "react";
import { ArrowUpRight, LayoutGrid, List } from "lucide-react";
import { apps } from "@/lib/apps";
import { useCanvas } from "@/lib/use-canvas";
import { useHash } from "@/lib/use-hash";
import { cn } from "@/lib/utils";
import { Star } from "../nameplate";
import { Cover } from "./cover";

// While a project's details show beside the grid, its tile sits on an orange card.
const selectedCard =
  "relative isolate aria-[current]:text-neutral-950 aria-[current]:before:absolute aria-[current]:before:-inset-x-2.5 aria-[current]:before:-top-2.5 aria-[current]:before:bottom-1.5 aria-[current]:before:-z-10 aria-[current]:before:rounded-3xl aria-[current]:before:bg-tangerine";

// Covers and captions share rows across the grid, so they line up. On a watch,
// each project fills most of the screen and scrolling settles on one at a time.
const tile =
  "row-span-2 grid grid-rows-subgrid watch:mb-4 watch:h-[88svh] watch:snap-center watch:grid-rows-[minmax(0,1fr)_auto]";

const fill =
  "canvas:aspect-auto canvas:h-full canvas:min-h-0 watch:aspect-auto watch:h-full watch:min-h-0";

function Tile({
  id,
  name,
  tagline,
  grid,
  current,
  wide = false,
  cover,
}: {
  id: string;
  name: string;
  tagline: string;
  grid: boolean;
  current: boolean;
  wide?: boolean;
  cover: ReactNode;
}) {
  const canvas = useCanvas();
  const contact = id === "contact";
  return (
    <li
      className={cn(
        grid && tile,
        grid && wide && "@[25.5rem]:col-span-2 split:@[22rem]:col-span-2",
      )}
    >
      <a
        href={`#${id}`}
        aria-haspopup={canvas ? undefined : "dialog"}
        aria-current={canvas && current ? "true" : undefined}
        data-ph-capture-attribute-interaction={
          contact ? "open_contact" : "expand_app"
        }
        data-ph-capture-attribute-app_id={contact ? undefined : id}
        className={cn(
          "group",
          grid
            ? cn("row-span-2 grid grid-rows-subgrid", selectedCard)
            : "flex items-center gap-5 py-5 aria-[current]:bg-tangerine aria-[current]:text-neutral-950 canvas:px-4 watch:py-3",
        )}
      >
        {grid && cover}
        <div
          className={cn(
            "@container/tile flex items-start justify-between gap-4",
            grid
              ? "pb-8 pt-3 canvas:pb-5 canvas:pt-2.5 watch:pb-0 watch:pt-2"
              : "flex-1",
          )}
        >
          <div
            className={cn(
              !grid &&
                "grid w-full gap-x-4 md:grid-cols-[32%_1fr] md:items-center split:grid-cols-1",
            )}
          >
            <h3
              className={cn(
                "text-2xl font-semibold tracking-[-0.045em] watch:text-lg watch:leading-tight",
                grid &&
                  "text-lg leading-tight @xs/tile:text-2xl canvas:text-lg",
              )}
            >
              {name}
            </h3>
            <p
              className={cn(
                "mt-1 text-[.9375rem] leading-relaxed tracking-tight text-muted-foreground group-aria-[current]:text-neutral-950 watch:mt-0 watch:text-[.9375rem] watch:leading-snug",
                grid &&
                  "text-sm leading-snug @xs/tile:text-[.9375rem] @xs/tile:leading-relaxed canvas:line-clamp-2 canvas:text-sm canvas:leading-snug",
              )}
            >
              {tagline}
            </p>
          </div>
          <span
            className={cn(
              "grid size-10 shrink-0 place-items-center rounded-full border transition-colors group-hover:border-tangerine group-hover:bg-tangerine group-hover:text-black canvas:hidden watch:hidden",
              grid && "hidden @xs/tile:grid",
            )}
          >
            <ArrowUpRight className="size-5" />
          </span>
        </div>
      </a>
    </li>
  );
}

export function AppIndex() {
  const [grid, setGrid] = useState(true);
  const hash = useHash();
  const selected =
    hash === "contact" || apps.some((app) => app.id === hash)
      ? hash
      : apps[0].id;

  return (
    <section
      id="apps"
      aria-labelledby="work-title"
      className="scroll-mt-5 border-t @container split:border-t-0 canvas:col-start-2 canvas:row-span-2 canvas:row-start-1 canvas:flex canvas:min-h-0 canvas:flex-col canvas:border-l canvas:border-t-0 canvas:px-8 canvas:pb-1"
    >
      <div className="flex items-center justify-between py-6 md:py-8 split:h-[clamp(3rem,13svh,5rem)] split:py-0 canvas:h-20 canvas:shrink-0 canvas:py-0 watch:py-3">
        <h2
          id="work-title"
          className="whitespace-nowrap text-[1.75rem] font-semibold leading-none max-[360px]:text-2xl tracking-[-0.055em] sm:text-4xl split:text-2xl canvas:text-2xl watch:text-xl"
        >
          Selected work{" "}
          <sup className="ml-0.5 align-super font-mono text-sm font-normal tracking-normal text-muted-foreground watch:hidden">
            ({apps.length})
          </sup>
        </h2>
        <ToggleGroup
          value={[grid ? "Grid" : "List"]}
          deselectable={false}
          onValueChange={([view]) => setGrid(view === "Grid")}
          aria-label="Project view"
          className="flex gap-0.5 rounded-full bg-foreground/[0.06] p-1 watch:hidden"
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
              <Icon className="size-4.5" />
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      {/* The first project takes two cells and the contact tile takes one, so
          ten projects fill twelve cells: complete rows of 2, 3, 4 or 6. */}
      <ol
        className={cn(
          grid
            ? "grid @[25.5rem]:grid-cols-2 @[25.5rem]:gap-x-4 split:@[22rem]:grid-cols-2 split:@[22rem]:gap-x-4 @3xl:grid-cols-3 @3xl:gap-x-6 split:@3xl:grid-cols-3 @min-[96rem]:grid-cols-4 @min-[140rem]:grid-cols-6 canvas:min-h-0 canvas:flex-1 canvas:grid-cols-4 canvas:grid-rows-[repeat(3,minmax(0,1fr)_auto)] canvas:gap-x-5 low:grid-cols-6 low:grid-rows-[repeat(2,minmax(0,1fr)_auto)]"
            : "divide-y border-y canvas:overflow-y-auto",
        )}
      >
        {apps.map((app, index) => (
          <Tile
            key={app.id}
            {...app}
            grid={grid}
            current={app.id === selected}
            wide={index === 0}
            cover={
              <Cover
                app={app}
                className={cn(
                  fill,
                  index === 0 &&
                    "@[25.5rem]:aspect-[2.1] split:@[22rem]:aspect-[2.1] @3xl:aspect-auto @3xl:h-full @3xl:min-h-0 split:@3xl:aspect-auto canvas:aspect-auto",
                )}
              />
            }
          />
        ))}
        <Tile
          id="contact"
          name="Work with me"
          tagline="Tell me about your project."
          grid={grid}
          current={selected === "contact"}
          cover={
            <span
              aria-hidden="true"
              className={cn(
                "grid aspect-[1.6] place-items-center overflow-hidden rounded-2xl bg-tangerine text-[7rem] text-neutral-950",
                fill,
              )}
            >
              <Star className="fill-current motion-safe:group-hover:rotate-45" />
            </span>
          }
        />
      </ol>
    </section>
  );
}
