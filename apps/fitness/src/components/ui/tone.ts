/**
 * Class overrides for parts that sit on an ink card (`Card tone="ink"`).
 * They apply only inside one, so a component can carry them everywhere.
 */
export const onInk = {
  /** An outline button: a light outline on ink. */
  outline:
    "in-data-[tone=ink]:border-ink-foreground/30 in-data-[tone=ink]:bg-transparent in-data-[tone=ink]:text-ink-foreground in-data-[tone=ink]:hover:bg-ink-foreground/10",
  /** Meta text. */
  muted: "in-data-[tone=ink]:text-ink-muted",
  /** A quiet chip. */
  chip: "in-data-[tone=ink]:bg-ink-foreground/10 in-data-[tone=ink]:text-ink-foreground",
};
