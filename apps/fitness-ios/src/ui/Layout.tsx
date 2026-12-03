import { cva } from "class-variance-authority";
import type { VariantProps } from "class-variance-authority";
import type { KetExpression } from "@bent/fitness-contracts/ket";
import { Ket } from "./Ket";
import type { ComponentRef, ReactNode, Ref } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import type { ScrollViewProps } from "react-native";
import { useCSSVariable } from "uniwind";
import { Symbol } from "./Symbol";
import type { SFSymbol } from "./Symbol";
import { AppText } from "./Text";
import type { TextTone } from "./Text";
import { cn } from "./utils";

/**
 * A screen's scrolling content under a native header. Insets follow the
 * header and tab bar automatically. Sections sit 32 points apart; group
 * related cards in a `Stack` 12 points apart.
 */
export type ScrollHandle = ComponentRef<typeof ScrollView>;

export function Screen({
  children,
  testID,
  onRefresh,
  refreshing = false,
  className,
  scrollRef,
  ...props
}: Omit<ScrollViewProps, "refreshControl"> & {
  children: ReactNode;
  testID?: string;
  onRefresh?: () => void;
  refreshing?: boolean;
  className?: string;
  /** The scroll view, for screens that scroll to a section. */
  scrollRef?: Ref<ScrollHandle>;
}) {
  const tint = useCSSVariable("--color-primary");
  return (
    <ScrollView
      ref={scrollRef}
      testID={testID}
      className="bg-screen flex-1"
      contentContainerClassName={cn("gap-8 px-4 pt-3 pb-12", className)}
      contentInsetAdjustmentBehavior="automatic"
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      refreshControl={
        onRefresh ? (
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={typeof tint === "string" ? tint : undefined}
          />
        ) : undefined
      }
      {...props}
    >
      {children}
    </ScrollView>
  );
}

/** Related cards or fields, 12 points apart. */
export function Stack({ children, className, testID }: { children: ReactNode; className?: string; testID?: string }) {
  return (
    <View data-slot="stack" testID={testID} className={cn("gap-3", className)}>
      {children}
    </View>
  );
}

/**
 * Card surfaces. `ink` is a hero panel with volt highlights; put `ink` and
 * `inkMuted` text and `primary` or `onInk` buttons on it. `accent` is a
 * soft volt panel.
 */
const cardVariants = cva("gap-3 rounded-card p-4 border-continuous", {
  variants: {
    tone: {
      default: "border-border bg-card border",
      ink: "border-ink-border bg-ink border",
      accent: "border-primary-line bg-primary-soft border",
      muted: "bg-card-alt",
    },
  },
  defaultVariants: { tone: "default" },
});

/** A rounded card for content that is not a list. */
export function Card({
  children,
  className,
  tone,
  testID,
}: VariantProps<typeof cardVariants> & { children: ReactNode; className?: string; testID?: string }) {
  return (
    <View data-slot="card" testID={testID} className={cn(cardVariants({ tone }), className)}>
      {children}
    </View>
  );
}

/** A section heading above cards that are not grouped lists. */
export function SectionTitle({
  children,
  trailing,
  className,
}: {
  children: string;
  trailing?: ReactNode;
  className?: string;
}) {
  return (
    <View data-slot="section-title" className={cn("flex-row items-end justify-between gap-3", className)}>
      <AppText textRole="title" weight="bold" accessibilityRole="header" className="shrink">
        {children}
      </AppText>
      {trailing}
    </View>
  );
}

const noticeVariants = cva("gap-3 rounded-control border p-3.5 border-continuous", {
  variants: {
    tone: {
      info: "border-primary-line bg-primary-soft",
      success: "border-done-border bg-done-soft",
      warning: "border-missed-border bg-missed-soft",
      danger: "border-danger bg-danger-soft",
    },
  },
  defaultVariants: { tone: "info" },
});
const noticeIcons = {
  info: { icon: "info.circle.fill", tint: "accent-primary" },
  success: { icon: "checkmark.circle.fill", tint: "accent-done" },
  warning: { icon: "exclamationmark.triangle.fill", tint: "accent-missed" },
  danger: { icon: "xmark.octagon.fill", tint: "accent-danger-foreground" },
} as const;

/** A short message with an icon, such as an error or a status. */
export function Notice({
  children,
  tone = "info",
  action,
  testID,
  ket,
  className,
}: {
  children: ReactNode;
  ket?: KetExpression;
  tone?: keyof typeof noticeIcons;
  action?: ReactNode;
  testID?: string;
  className?: string;
}) {
  const style = noticeIcons[tone];
  return (
    <View
      data-slot="notice"
      className={cn(noticeVariants({ tone }), className)}
      accessibilityRole={tone === "danger" ? "alert" : undefined}
    >
      <View className={cn("flex-row gap-2.5", ket && "items-center")}>
        {ket ? (
          <Ket expression={ket} motion size={68} />
        ) : (
          <Symbol name={style.icon} size={18} tintColorClassName={style.tint} />
        )}
        <AppText textRole="footnote" testID={testID} className="flex-1">
          {children}
        </AppText>
      </View>
      {action}
    </View>
  );
}

/** A centred message for an empty list or a screen with nothing to show yet. */
export function EmptyState({
  icon,
  title,
  body,
  action,
  ket,
}: {
  icon: SFSymbol;
  ket?: KetExpression;
  title: string;
  body?: string;
  action?: ReactNode;
}) {
  return (
    <View data-slot="empty-state" className="items-center gap-2 px-6 py-10">
      {ket ? (
        <Ket expression={ket} motion size={104} />
      ) : (
        <View className="bg-primary-soft mb-1 size-16 items-center justify-center rounded-full">
          <Symbol name={icon} size={28} tintColorClassName="accent-primary" />
        </View>
      )}
      <AppText textRole="headline" weight="bold" className="text-center">
        {title}
      </AppText>
      {body ? (
        <AppText textRole="footnote" tone="muted" className="text-center">
          {body}
        </AppText>
      ) : null}
      {action ? <View className="mt-3">{action}</View> : null}
    </View>
  );
}

const badgeVariants = cva("flex-row items-center gap-1 self-start rounded-full border px-2.5 py-1", {
  variants: {
    tone: {
      default: "border-border bg-card-alt",
      primary: "border-primary-line bg-primary-soft",
      done: "border-done-border bg-done-soft",
      missed: "border-missed-border bg-missed-soft",
      volt: "border-volt bg-volt",
      ink: "border-ink-muted bg-transparent",
    },
  },
  defaultVariants: { tone: "default" },
});
type BadgeTone = NonNullable<VariantProps<typeof badgeVariants>["tone"]>;
const badgeText: Record<BadgeTone, TextTone> = {
  default: "muted",
  primary: "primary",
  done: "done",
  missed: "missed",
  volt: "onVolt",
  ink: "ink",
};
const badgeTints: Record<BadgeTone, string> = {
  default: "accent-foreground-muted",
  primary: "accent-primary",
  done: "accent-done",
  missed: "accent-missed",
  volt: "accent-volt-foreground",
  ink: "accent-volt",
};

/** A small rounded label, such as a session type or status. */
export function Badge({
  label,
  tone = "default",
  icon,
  className,
}: {
  label: string;
  tone?: BadgeTone;
  icon?: SFSymbol;
  className?: string;
}) {
  return (
    <View data-slot="badge" className={cn(badgeVariants({ tone }), className)}>
      {icon ? <Symbol name={icon} size={11} weight="semibold" tintColorClassName={badgeTints[tone]} /> : null}
      <AppText textRole="caption" weight="bold" tone={badgeText[tone]}>
        {label}
      </AppText>
    </View>
  );
}

const meterVariants = cva("h-2 overflow-hidden rounded-full", {
  variants: {
    tone: {
      default: "bg-meter-track",
      done: "bg-meter-track",
      missed: "bg-meter-track",
      onInk: "bg-ink-foreground/15",
    },
  },
  defaultVariants: { tone: "default" },
});

/**
 * A bar showing a share of the work done: volt on an ink track, green for
 * a reached target and orange for one gone over. Screen readers skip it;
 * give the value in text beside it.
 */
export function Meter({
  fraction,
  tone = "default",
  className,
}: {
  fraction: number;
  tone?: NonNullable<VariantProps<typeof meterVariants>["tone"]>;
  className?: string;
}) {
  const percent = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
  return (
    <View
      data-slot="meter"
      className={cn(meterVariants({ tone }), className)}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View
        className={cn(
          "h-full rounded-full",
          tone === "done" ? "bg-done" : tone === "missed" ? "bg-missed" : "bg-meter-fill",
        )}
        // eslint-disable-next-line no-restricted-syntax -- the fill's width is the measured fraction.
        style={{ width: `${percent}%` }}
      />
    </View>
  );
}
