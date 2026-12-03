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
      className="bg-screen flex-1 items-center justify-center"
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
    <SkeletonGroup label={label} className="bg-screen flex-1" testID="screen-loading">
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
          <View className="border-border bg-card gap-3.5 rounded-card border p-4 border-continuous">
            <Skeleton className="h-9" />
            <View className="flex-row gap-1">
              {Array.from({ length: 7 }, (_, index) => (
                <Skeleton key={index} className="h-32 flex-1" />
              ))}
            </View>
            <Skeleton className="h-4 w-3/4" />
            <View className="border-border gap-4 border-t pt-3">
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
          <View className="border-ink-border bg-ink gap-4 rounded-card border p-5 border-continuous">
            <Skeleton className="bg-ink-foreground/15 h-4 w-24" />
            <Skeleton className="bg-ink-foreground/15 h-9 w-48" />
            <Skeleton className="bg-ink-foreground/15 h-5 w-56" />
            <Skeleton className="bg-ink-foreground/15 h-12 rounded-full" />
            <Skeleton className="bg-ink-foreground/15 h-12 rounded-full" />
          </View>
        </View>
      </View>
    </SkeletonGroup>
  );
}
