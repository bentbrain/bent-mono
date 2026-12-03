import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { AccessibilityInfo, Animated, Easing, View } from "react-native";
import { withUniwind } from "uniwind";
import { cn } from "./utils";

const AnimatedView = withUniwind(Animated.View);

/*
 * Every skeleton pulses together from one shared value, so placeholders
 * across a screen fade in step. With Reduce Motion on, they stay still.
 */
const pulse = new Animated.Value(1);
let users = 0;
let loop: Animated.CompositeAnimation | null = null;

function startPulse() {
  users += 1;
  if (loop) return;
  loop = Animated.loop(
    Animated.sequence([
      Animated.timing(pulse, {
        toValue: 0.45,
        duration: 800,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      }),
      Animated.timing(pulse, { toValue: 1, duration: 800, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
    ]),
  );
  loop.start();
}

function stopPulse() {
  users -= 1;
  if (users > 0 || !loop) return;
  loop.stop();
  loop = null;
  pulse.setValue(1);
}

/**
 * Whether the pulse may run. It starts still and moves only once iOS says
 * Reduce Motion is off; a change event wins over the first reading.
 */
function useMotionAllowed() {
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    let active = true;
    let receivedEvent = false;
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (reduced) => {
      receivedEvent = true;
      setAllowed(!reduced);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (reduced) => {
        if (active && !receivedEvent) setAllowed(!reduced);
      },
      () => {},
    );
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);
  return allowed;
}

/**
 * A placeholder in the size and place of content that is loading, so
 * nothing moves when the content arrives. Size it with classes. Screen
 * readers skip it; name what is loading with `SkeletonGroup`.
 */
export function Skeleton({ className }: { className?: string }) {
  const motion = useMotionAllowed();
  useEffect(() => {
    if (!motion) return;
    startPulse();
    return stopPulse;
  }, [motion]);
  return (
    <AnimatedView
      data-slot="skeleton"
      className={cn("rounded-control bg-card-alt border-continuous", className)}
      // eslint-disable-next-line no-restricted-syntax -- the pulse is an animated value.
      style={motion ? { opacity: pulse } : undefined}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}

/** Skeletons for one loading region, read by VoiceOver as `label`. */
export function SkeletonGroup({
  label,
  children,
  className,
  testID,
}: {
  label: string;
  children: ReactNode;
  className?: string;
  testID?: string;
}) {
  return (
    <View
      data-slot="skeleton-group"
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityState={{ busy: true }}
      testID={testID}
      className={className}
    >
      {children}
    </View>
  );
}
