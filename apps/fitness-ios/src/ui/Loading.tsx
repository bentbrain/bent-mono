import { View } from "react-native";
import { Ket } from "./Ket";
import { Skeleton, SkeletonGroup } from "./Skeleton";

/**
 * The first screen while the app reads the saved sign-in: Ket on the page,
 * as at launch, until the app knows which screen to open.
 */
export function LaunchScreen({ label }: { label: string }) {
  return (
    <View
      className="flex-1 items-center justify-center bg-screen"
      accessible
      accessibilityLabel={label}
      testID="screen-loading"
    >
      <Ket size={68} />
    </View>
  );
}

/**
 * The Week screen's layout while an account opens for the first time on
 * this iPhone: the title, the date bar, the week board, the session
 * buttons and today's card, in the places the content takes when it arrives.
 */
export function WeekSkeleton({ label }: { label: string }) {
  return (
    <SkeletonGroup label={label} className="flex-1 bg-screen" testID="screen-loading">
      <View className="gap-8 px-4 pt-safe-offset-17">
        <View className="gap-2">
          <View className="flex-row items-center gap-2.5">
            <Ket size={48} />
            <Skeleton className="h-9 w-44" />
          </View>
          <Skeleton className="h-5 w-52" />
        </View>
        <View className="gap-3">
          <Skeleton className="h-15 rounded-card" />
          <View className="gap-3.5 rounded-card border border-border bg-card p-4 border-continuous">
            <Skeleton className="h-9" />
            <View className="flex-row gap-1">
              {Array.from({ length: 7 }, (_, index) => (
                <Skeleton key={index} className="h-32 flex-1" />
              ))}
            </View>
            <Skeleton className="h-4 w-3/4" />
            <View className="gap-4 border-t border-border pt-3">
              <Skeleton className="h-10 w-44 rounded-full" />
              <Skeleton className="h-5 w-52" />
            </View>
          </View>
        </View>
        <View className="gap-3">
          <View className="flex-row gap-2">
            <Skeleton className="h-12 w-44 rounded-full" />
            <Skeleton className="h-12 w-36 rounded-full" />
          </View>
          <View className="gap-4 rounded-card border border-ink-border bg-ink p-5 border-continuous">
            <Skeleton className="h-4 w-24 bg-ink-foreground/15" />
            <Skeleton className="h-9 w-48 bg-ink-foreground/15" />
            <Skeleton className="h-5 w-56 bg-ink-foreground/15" />
            <Skeleton className="h-12 rounded-full bg-ink-foreground/15" />
            <Skeleton className="h-12 rounded-full bg-ink-foreground/15" />
          </View>
        </View>
      </View>
    </SkeletonGroup>
  );
}
