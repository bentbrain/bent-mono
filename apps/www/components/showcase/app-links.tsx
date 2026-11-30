import { Button } from "@/components/ui/button";
import type { ShowcaseApp } from "@/lib/apps";
import { cn } from "@/lib/utils";

export function AppLinks({
  app,
  size = "lg",
  className,
  buttonClassName,
}: Readonly<{
  app: ShowcaseApp;
  size?: "default" | "lg";
  className?: string;
  buttonClassName?: string;
}>) {
  return (
    <div className={cn("flex gap-2", className)}>
      {app.source ? (
        <Button
          asChild
          size={size}
          variant="outline"
          className={cn("font-mono", buttonClassName)}
        >
          <a
            href={app.source}
            target="_blank"
            rel="noopener noreferrer"
            data-ph-capture-attribute-interaction="open_source"
            data-ph-capture-attribute-app_id={app.id}
          >
            Source
            <span className="sr-only">
              {" "}
              code for {app.name} (opens in a new tab)
            </span>
            <span aria-hidden="true">↗</span>
          </a>
        </Button>
      ) : null}
      <Button asChild size={size} className={cn("font-mono", buttonClassName)}>
        <a
          href={`https://${app.domain}/`}
          target="_blank"
          rel="noopener noreferrer"
          data-ph-capture-attribute-interaction="open_app"
          data-ph-capture-attribute-app_id={app.id}
        >
          Open
          <span className="sr-only"> {app.name} (opens in a new tab)</span>
          <span aria-hidden="true">↗</span>
        </a>
      </Button>
    </div>
  );
}
