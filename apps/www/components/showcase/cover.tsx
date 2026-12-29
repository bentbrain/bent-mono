import Image from "next/image";
import type { AppId, ShowcaseApp } from "@/lib/apps";
import { cn } from "@/lib/utils";

const colours: Record<AppId, string> = {
  fitness: "bg-[#50e7f5]",
  toolbar: "bg-[#c8c0f6]",
  shop: "bg-[#a7c4fc]",
  home: "bg-[#f5dfba]",
  trackmap: "bg-[#98cfd5]",
  drive: "bg-[#f89c85]",
  jp: "bg-[#f8cbd8]",
  rockbusters: "bg-[#a1d4b8]",
  stay: "bg-[#bad9ff]",
  collage: "bg-[#ffd580]",
};

const phones: ReadonlySet<AppId> = new Set([
  "fitness",
  "rockbusters",
  "trackmap",
]);

function Handset({
  app,
  dark = false,
  className,
}: {
  app: ShowcaseApp;
  dark?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "absolute w-[38%] overflow-hidden rounded-[15%/7%] border-2 border-stone-600 bg-neutral-950 p-[1%] shadow-[5px_14px_22px_#0003] ring-1 ring-black",
        dark ? "left-[54%] top-[21%]" : "left-[12%] top-[10%]",
        className,
      )}
    >
      <span
        className={cn(
          "block overflow-hidden rounded-[13%/6%]",
          dark ? "bg-[#10151a]" : (app.mobile.statusBar ?? "bg-white"),
        )}
      >
        <span className="mx-auto my-[3%] block aspect-[4/1] w-[26%] rounded-full bg-black" />
        <Image
          src={(dark && app.mobile.dark) || app.mobile.image}
          alt=""
          sizes="(min-width: 768px) 240px, 45vw"
        />
      </span>
    </span>
  );
}

/**
 * The artwork keeps its 1.6:1 shape at any cover size. Phones fill the height,
 * so they always run off the bottom edge. Windows and the 3D model stay whole.
 */
export function Cover({
  app,
  className,
}: {
  app: ShowcaseApp;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative block aspect-[1.6] overflow-hidden rounded-2xl [container-type:size]",
        colours[app.id],
        className,
      )}
    >
      <span className="absolute inset-0 flex items-center justify-center motion-safe:transition-transform motion-safe:duration-500 motion-safe:group-hover:scale-[1.035]">
        <span
          className={cn(
            "relative block aspect-[1.6] shrink-0",
            phones.has(app.id) ? "h-full" : "w-[min(100cqw,160cqh)]",
          )}
        >
          {app.id === "fitness" ? (
            <span className="absolute inset-0 -rotate-12">
              <Handset app={app} />
              <Handset app={app} dark />
            </span>
          ) : app.id === "rockbusters" || app.id === "trackmap" ? (
            <Handset
              app={app}
              className={cn(
                "left-[27%] w-[46%]",
                app.id === "rockbusters" ? "rotate-6" : "-rotate-6",
              )}
            />
          ) : app.id === "home" ? (
            <Image
              src={app.desktop.image}
              alt=""
              sizes="(min-width: 768px) 1080px, 155vw"
              className="absolute left-1/2 top-[48%] h-[148%] w-auto max-w-none -translate-x-1/2 -translate-y-[34%] mix-blend-multiply [clip-path:inset(8%_20%_30%)]"
            />
          ) : (
            <span
              className={cn(
                "absolute left-[9%] top-[14%] w-[82%] overflow-hidden rounded-[2%/3%] bg-white shadow-[0_12px_28px_#0002]",
                app.id === "toolbar" && "left-[6%] w-[88%]",
                app.id === "collage" && "top-[10%] -rotate-3",
              )}
            >
              <span className="flex items-center gap-[1%] border-b border-black/10 bg-[#fafafa] px-[3%] py-[1.6%]">
                <span className="aspect-square w-[1.8%] rounded-full bg-[#fa6c61]" />
                <span className="aspect-square w-[1.8%] rounded-full bg-[#fdbc4e]" />
                <span className="aspect-square w-[1.8%] rounded-full bg-[#36c941]" />
              </span>
              <Image
                src={app.desktop.image}
                alt=""
                sizes="(min-width: 768px) 820px, 120vw"
                className="block w-full"
              />
            </span>
          )}
        </span>
      </span>
    </span>
  );
}
