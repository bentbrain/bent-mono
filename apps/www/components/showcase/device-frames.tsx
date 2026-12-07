import Image from "next/image";
import type { CSSProperties } from "react";
import type { PhoneScreenshot, Screenshot } from "@/lib/apps";
import { cn } from "@/lib/utils";

type FrameProps = Readonly<{
  screenshot: Screenshot;
  /** Overrides the screenshot's description, for example with "" when decorative. */
  alt?: string;
  sizes: string;
}>;

/**
 * The screenshot in the site's colour scheme. With a dark variant, both
 * images render and CSS shows the one matching the theme; the hidden one is
 * lazy, so the browser doesn't download it.
 */
function ThemedImage({ screenshot, alt = screenshot.alt, sizes }: FrameProps) {
  const { image, dark } = screenshot;
  return (
    <>
      <Image
        src={image}
        alt={alt}
        placeholder="blur"
        sizes={sizes}
        className={cn("block h-auto w-full", dark && "dark:hidden")}
      />
      {dark ? (
        <Image
          src={dark}
          alt={alt}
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
    <figure className="w-[min(82vw,46rem)] shrink-0 snap-start border border-border bg-background shadow-[0_24px_60px_-32px_rgb(0_0_0/0.35)] dark:shadow-none">
      <div className="flex h-8 items-center gap-3 border-b border-border px-3">
        <span aria-hidden="true" className="flex gap-1.5">
          <span className="size-2.5 bg-muted-foreground/30" />
          <span className="size-2.5 bg-muted-foreground/30" />
          <span className="size-2.5 bg-muted-foreground/30" />
        </span>
        <span className="mx-auto truncate font-mono text-[11px] text-muted-foreground">
          {domain}
        </span>
        <span aria-hidden="true" className="w-[3.25rem]" />
      </div>
      <ThemedImage
        screenshot={screenshot}
        sizes="(min-width: 768px) 46rem, 82vw"
      />
    </figure>
  );
}

export function PhoneFrame({
  screenshot,
  alt,
  className,
  sizes = "(min-width: 768px) 15rem, 52vw",
}: Readonly<{
  screenshot: PhoneScreenshot;
  alt?: string;
  className?: string;
  sizes?: string;
}>) {
  const statusBar = screenshot.statusBar ?? "#ffffff";
  // The status bar follows the screenshot shown, so a light screenshot keeps
  // its own colour when the app has no dark variant.
  const darkStatusBar = screenshot.dark
    ? (screenshot.darkStatusBar ?? "#000000")
    : statusBar;
  return (
    <figure
      className={cn(
        "w-[min(52vw,15rem)] shrink-0 snap-start rounded-[2.25rem] bg-neutral-950 p-2 shadow-[0_24px_60px_-32px_rgb(0_0_0/0.45)] ring-1 ring-neutral-800 dark:ring-neutral-700",
        className,
      )}
    >
      <div className="overflow-hidden rounded-[1.75rem] bg-white">
        <div
          aria-hidden="true"
          className="flex h-7 items-center justify-center [background:var(--status-bar)] dark:[background:var(--status-bar-dark)]"
          style={
            {
              "--status-bar": statusBar,
              "--status-bar-dark": darkStatusBar,
            } as CSSProperties
          }
        >
          <span className="h-4 w-16 rounded-full bg-neutral-950" />
        </div>
        <ThemedImage screenshot={screenshot} alt={alt} sizes={sizes} />
      </div>
    </figure>
  );
}
