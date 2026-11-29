import { definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/react/primitive";

type PageRegionOptions = {
  /** The landmark the region is. */
  kind?: "navigation" | "banner";
};

/**
 * A named part of the page, like the main navigation, that a browser
 * agent's step can put first to tell its controls apart from others with
 * the same words, as in "Main navigation > Week". It takes no actions.
 */
const pageRegion = definePrimitive({
  name: "page-region",
  options: { kind: "string" },
  state: (options: PageRegionOptions) => ({
    kind: options.kind ?? "navigation",
  }),
  sync: (options) => ({ kind: options.kind ?? "navigation" }),
  api: () => ({}),
  slots: (slot) => ({
    root: slot({
      role: (state) => state.kind,
      roles: ["navigation", "banner"],
    }),
  }),
  agent: { actions: [] },
});

/** Render as the region's element with `render`, like `<nav />`. */
export const { Root: PageRegion } = createParts(pageRegion, { root: "nav" });
