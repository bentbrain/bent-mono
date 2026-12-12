import { ArrowUpRight, Code2, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ShowcaseApp } from "@/lib/apps";

export function AppLinks({ app }: { app: ShowcaseApp }) {
  const repository = app.source?.split("/tree/")[0];
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        className="h-11 px-5"
        render={
          <a
            href={`https://${app.domain}/`}
            target="_blank"
            rel="noopener noreferrer"
            data-ph-capture-attribute-interaction="open_app"
            data-ph-capture-attribute-app_id={app.id}
          />
        }
      >
        Visit site <ArrowUpRight />
      </Button>
      {app.source && (
        <>
          <Button
            variant="outline"
            className="h-11 px-4"
            render={
              <a
                href={app.source}
                target="_blank"
                rel="noopener noreferrer"
                data-ph-capture-attribute-interaction="open_source"
                data-ph-capture-attribute-app_id={app.id}
              />
            }
          >
            <Code2 /> Source
          </Button>
          <Button
            variant="outline"
            className="h-11 px-4"
            render={
              <a
                href={repository}
                target="_blank"
                rel="noopener noreferrer"
                data-ph-capture-attribute-interaction="star_repository"
                data-ph-capture-attribute-app_id={app.id}
              />
            }
          >
            <Star /> Star on GitHub{" "}
            <span className="sr-only">({repository?.split("/").at(-1)})</span>
          </Button>
        </>
      )}
    </div>
  );
}
