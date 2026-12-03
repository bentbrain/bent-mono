import { Pressable, View } from "react-native";
import { addDays, completedActivity, formatDate, formatShortDate } from "@bent/fitness-contracts/domain";
import { useConfiguredAccount } from "../../account/AccountProvider";
import { IconButton } from "../../ui/Button";
import { haptic } from "../../ui/haptics";
import { Symbol } from "../../ui/Symbol";
import { AppText } from "../../ui/Text";
import { cn } from "../../ui/utils";
import type { DayState } from "./logic";
import { weekDays } from "@bent/fitness-contracts/week";
import { boardLabel, dayInfo } from "./logic";

const surfaces: Record<DayState, string> = {
  done: "border-done-border bg-done-soft",
  missed: "border-missed-border bg-missed-soft",
  planned: "border-border bg-card-alt",
  rest: "border-transparent bg-transparent",
};

const markSizes = { default: "size-[18px]", small: "size-3" } as const;

/**
 * The round marker under each day: a tick, a dash, a ring or a dot. On the
 * selected day the cell is volt, so the ring and dot take ink.
 */
function StateMark({
  state,
  size = "default",
  onVolt = false,
}: {
  state: DayState;
  size?: keyof typeof markSizes;
  onVolt?: boolean;
}) {
  if (state === "rest")
    return (
      <View className={cn("items-center justify-center", markSizes[size])}>
        <View className={cn("size-1.5 rounded-full", onVolt ? "bg-volt-foreground" : "bg-border-strong")} />
      </View>
    );
  return (
    <View
      className={cn(
        "items-center justify-center rounded-full",
        markSizes[size],
        state === "done" && "bg-done",
        state === "missed" && "bg-missed",
        state === "planned" && cn("border-2", onVolt ? "border-volt-foreground" : "border-primary"),
      )}
    >
      {state === "done" ? (
        <Symbol name="checkmark" size={size === "small" ? 7 : 10} weight="bold" tintColorClassName="accent-on-done" />
      ) : state === "missed" ? (
        <Symbol name="minus" size={size === "small" ? 7 : 10} weight="bold" tintColorClassName="accent-on-missed" />
      ) : null}
    </View>
  );
}

/** The training week: seven day cells with their plan and what was recorded. */
export function WeekBoard({ monday }: { monday: string }) {
  const { settings, sync, today, date, setDate } = useConfiguredAccount();
  const activity = completedActivity(sync.records);
  return (
    <View className="gap-3" accessibilityLabel="Training week">
      <View className="flex-row items-center justify-between gap-2">
        <IconButton
          icon="chevron.left"
          label="Previous week"
          size="md"
          onPress={() => setDate(addDays(date, -7))}
          testID="week-previous"
        />
        <AppText textRole="headline" weight="bold" accessibilityRole="header" numeric>
          {formatShortDate(monday)} – {formatShortDate(addDays(monday, 6))}
        </AppText>
        <IconButton
          icon="chevron.right"
          label="Next week"
          size="md"
          onPress={() => setDate(addDays(date, 7))}
          testID="week-next"
        />
      </View>
      <View className="flex-row gap-1">
        {weekDays(monday).map((day) => {
          const info = dayInfo(settings, activity, day, today);
          const [kind, detail] =
            info.sessions.length > 1 ? [`${info.sessions.length}×`, ""] : boardLabel(info.plan.type, info.name);
          const weekday = formatShortDate(day).split(" ")[0];
          const isToday = day === today;
          const selected = day === date;
          return (
            <Pressable
              key={day}
              testID={`week-day-${day}`}
              accessibilityRole="button"
              accessibilityLabel={`${formatDate(day)}${isToday ? ", today" : ""}: ${info.name}, ${info.status}`}
              accessibilityState={{ selected }}
              onPress={() => {
                if (selected) return;
                haptic("selection");
                setDate(day);
              }}
              className={cn(
                "min-h-28 min-w-0 flex-1 items-center gap-1 rounded-control border px-0.5 pb-2.5 pt-2 border-continuous active:opacity-70",
                selected ? "border-volt bg-volt" : surfaces[info.state],
              )}
            >
              <AppText
                textRole="micro"
                weight="bold"
                tone={selected ? "onVolt" : isToday ? "primary" : "muted"}
                className="uppercase tracking-wide"
              >
                {weekday}
              </AppText>
              <View
                className={cn(
                  "size-7 items-center justify-center rounded-full",
                  isToday && (selected ? "bg-volt-foreground" : "bg-primary"),
                )}
              >
                <AppText
                  textRole="body"
                  weight="heavy"
                  tone={isToday ? (selected ? "volt" : "inverse") : selected ? "onVolt" : "default"}
                  numeric
                >
                  {Number(day.slice(8))}
                </AppText>
              </View>
              <View className="items-center">
                <AppText
                  textRole="micro"
                  weight="medium"
                  tone={selected ? "onVolt" : info.state === "rest" ? "muted" : "secondary"}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.8}
                >
                  {kind}
                </AppText>
                {detail ? (
                  <AppText textRole="label" weight="bold" tone={selected ? "onVolt" : "default"} numberOfLines={1}>
                    {detail}
                  </AppText>
                ) : null}
              </View>
              <View className="mt-auto">
                <StateMark state={info.state} onVolt={selected} />
              </View>
            </Pressable>
          );
        })}
      </View>
      <View
        className="flex-row flex-wrap gap-x-3.5 gap-y-1.5"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {(
          [
            ["done", "Done"],
            ["planned", "Planned"],
            ["missed", "Not recorded"],
            ["rest", "Rest"],
          ] as const
        ).map(([state, label]) => (
          <View key={state} className="flex-row items-center gap-1.5">
            <StateMark state={state} size="small" />
            <AppText textRole="caption" tone="muted">
              {label}
            </AppText>
          </View>
        ))}
      </View>
    </View>
  );
}
