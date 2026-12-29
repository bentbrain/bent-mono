import Image from "next/image";
import type { PhoneScreenshot, Screenshot } from "@/lib/apps";
import { cn } from "@/lib/utils";

type FrameProps = Readonly<{
  screenshot: Screenshot;
  sizes: string;
}>;

/**
 * The screenshot in the site's colour scheme. With a dark variant, both
 * images render and CSS shows the one matching the theme; the hidden one is
 * lazy, so the browser doesn't download it.
 */
function ThemedImage({ screenshot, sizes }: FrameProps) {
  const { image, dark } = screenshot;
  return (
    <>
      <Image
        src={image}
        alt={screenshot.alt}
        placeholder="blur"
        sizes={sizes}
        className={cn("block h-auto w-full", dark && "dark:hidden")}
      />
      {dark ? (
        <Image
          src={dark}
          alt={screenshot.alt}
          placeholder="blur"
          sizes={sizes}
          className="hidden h-auto w-full dark:block"
        />
      ) : null}
    </>
  );
}

export function BrowserFrame({
  screenshot,
  domain,
}: Readonly<{ screenshot: Screenshot; domain: string }>) {
  return (
    <figure className="w-[min(82cqw,43rem)] shrink-0 snap-start @2xl:min-w-0 @2xl:shrink split:w-[min(80%,43rem,calc((100svh-9rem)*1.6))] split:shrink-0 watch:hidden overflow-hidden rounded-xl border border-border bg-background shadow-[0_24px_60px_-32px_rgb(0_0_0/0.35)] dark:shadow-none">
      <div className="flex h-8 items-center gap-3 border-b border-border px-3">
        <span aria-hidden="true" className="flex gap-1.5">
          <span className="size-2.5 rounded-full bg-muted-foreground/30" />
          <span className="size-2.5 rounded-full bg-muted-foreground/30" />
          <span className="size-2.5 rounded-full bg-muted-foreground/30" />
        </span>
        <span className="mx-auto truncate font-mono text-[.6875rem] text-muted-foreground">
          {domain}
        </span>
        <span aria-hidden="true" className="w-[3.25rem]" />
      </div>
      <ThemedImage
        screenshot={screenshot}
        sizes="(min-width: 768px) 65rem, 82vw"
      />
    </figure>
  );
}

/** Its corners, bezel and camera cutout scale with its width. */
export function PhoneFrame({ screenshot }: { screenshot: PhoneScreenshot }) {
  return (
    <figure className="@container w-[min(52cqw,12rem)] shrink-0 snap-start split:w-[min(12rem,calc((100svh-7rem)*.45))] watch:w-[min(80cqw,12rem)]">
      <div className="rounded-[18.75cqw] bg-neutral-950 p-[4.2cqw] shadow-[0_24px_60px_-32px_rgb(0_0_0/0.45)] ring-1 ring-neutral-800 dark:ring-neutral-700">
        <div className="overflow-hidden rounded-[14.6cqw] bg-white">
          <div
            aria-hidden="true"
            className={cn(
              "flex h-[14.6cqw] items-center justify-center",
              screenshot.statusBar,
              screenshot.dark && (screenshot.darkStatusBar ?? "dark:bg-black"),
            )}
          >
            <span className="h-[8.3cqw] w-[33.3cqw] rounded-full bg-neutral-950" />
          </div>
          <ThemedImage screenshot={screenshot} sizes="18rem" />
        </div>
      </div>
    </figure>
  );
}
