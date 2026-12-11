import { ArrowUpRight, Code2, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ShowcaseApp } from "@/lib/apps";

export function AppLinks({ app }: { app: ShowcaseApp }) {
  const repository = app.source?.split("/tree/")[0];
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        asChild
        className="h-11 rounded-full bg-foreground px-5 text-background hover:bg-foreground/85"
      >
        <a
          href={`https://${app.domain}/`}
          target="_blank"
          rel="noopener noreferrer"
          data-ph-capture-attribute-interaction="open_app"
          data-ph-capture-attribute-app_id={app.id}
        >
          Visit site <ArrowUpRight />
        </a>
      </Button>
      {app.source && (
        <>
          <Button
            asChild
            variant="outline"
            className="h-11 rounded-full border-border px-4 shadow-none"
          >
            <a
              href={app.source}
              target="_blank"
              rel="noopener noreferrer"
              data-ph-capture-attribute-interaction="open_source"
              data-ph-capture-attribute-app_id={app.id}
            >
              <Code2 /> Source
            </a>
          </Button>
          <Button
            asChild
            variant="outline"
            className="h-11 rounded-full border-border px-4 shadow-none"
          >
            <a
              href={repository}
              target="_blank"
              rel="noopener noreferrer"
              data-ph-capture-attribute-interaction="star_repository"
              data-ph-capture-attribute-app_id={app.id}
            >
              <Star /> Star on GitHub{" "}
              <span className="sr-only">({repository?.split("/").at(-1)})</span>
            </a>
          </Button>
        </>
      )}
    </div>
  );
}
