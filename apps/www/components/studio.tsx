"use client";

import { Button } from "@bent/ui/sdk/button";
import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";

export function ThemeSwitch() {
  const { resolvedTheme, setTheme } = useTheme();
  return (
    <Button
      type="button"
      aria-label="Toggle light and dark theme"
      onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
      className="grid size-10 place-items-center rounded-full hover:bg-foreground/5"
    >
      <Moon className="size-5 dark:hidden" />
      <Sun className="hidden size-5 dark:block" />
    </Button>
  );
}

const brisbane = new Intl.DateTimeFormat("en-AU", {
  timeZone: "Australia/Brisbane",
  hour: "numeric",
  minute: "2-digit",
});

export function LocalTime() {
  const [time, setTime] = useState("");
  useEffect(() => {
    const update = () => setTime(brisbane.format(new Date()));
    update();
    const timer = setInterval(update, 10000);
    return () => clearInterval(timer);
  }, []);
  return (
    <p className="flex items-center gap-2 font-mono text-xs font-medium uppercase tracking-wide">
      <svg
        viewBox="0 0 20 20"
        className="size-5 fill-tangerine"
        aria-hidden="true"
      >
        <path d="M9 0h2v3H9zM9 17h2v3H9zM0 9h3v2H0zm17 0h3v2h-3zM3 3h2v2H3zm12 0h2v2h-2zM3 15h2v2H3zm12 0h2v2h-2zM7 5h6v2h2v6h-2v2H7v-2H5V7h2z" />
      </svg>
      Brisbane, AU{" "}
      {time && (
        <>
          <span aria-hidden="true" className="text-muted-foreground">
            /
          </span>
          {time}
        </>
      )}
    </p>
  );
}
