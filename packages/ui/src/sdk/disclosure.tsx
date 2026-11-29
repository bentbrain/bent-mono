"use client";

import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@ui-sdk/react/collapsible";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "../utils";

export type DisclosureProps = Omit<
  ComponentProps<typeof Collapsible>,
  "children" | "className"
> & {
  /** The trigger's text, which also names the panel. */
  summary: ReactNode;
  children: ReactNode;
  className?: string;
};

/**
 * A panel that its summary shows and hides, like `<details>`. The closed
 * panel stays on the page, hidden until found, so browser Find and links
 * into it can still reveal it.
 */
export function Disclosure({
  summary,
  children,
  className,
  ...props
}: DisclosureProps) {
  return (
    <Collapsible {...props} className={cn("bent-disclosure", className)}>
      <CollapsibleTrigger className="bent-disclosure-trigger">
        {summary}
      </CollapsibleTrigger>
      <CollapsiblePanel className="bent-disclosure-panel" hiddenUntilFound>
        {children}
      </CollapsiblePanel>
    </Collapsible>
  );
}
