import { Image } from "expo-image";
import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";
import type { PebbleExpression } from "@bent/fitness-contracts/pebble";

import neutral from "@bent/fitness-contracts/pebble-assets/pebble-default.png";
import nudge from "@bent/fitness-contracts/pebble-assets/pebble-nudge.png";
import focus from "@bent/fitness-contracts/pebble-assets/pebble-focus.png";
import rest from "@bent/fitness-contracts/pebble-assets/pebble-rest.png";
import wink from "@bent/fitness-contracts/pebble-assets/pebble-wink.png";
import celebrate from "@bent/fitness-contracts/pebble-assets/pebble-celebrate.png";

import neutralMotion from "@bent/fitness-contracts/pebble-assets/pebble-default.webp";
import nudgeMotion from "@bent/fitness-contracts/pebble-assets/pebble-nudge.webp";
import focusMotion from "@bent/fitness-contracts/pebble-assets/pebble-focus.webp";
import restMotion from "@bent/fitness-contracts/pebble-assets/pebble-rest.webp";
import celebrateMotion from "@bent/fitness-contracts/pebble-assets/pebble-celebrate.webp";

const animated: Partial<Record<PebbleExpression, number>> = {
  default: neutralMotion,
  nudge: nudgeMotion,
  focus: focusMotion,
  rest: restMotion,
  celebrate: celebrateMotion,
};

const assets = { default: neutral, nudge, focus, rest, wink, celebrate };

/** Decorative artwork. The surrounding labels carry the state and action. */
export function Pebble({
  expression = "default",
  size = 28,
  motion = false,
}: {
  expression?: PebbleExpression;
  size?: number;
  motion?: boolean;
}) {
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    if (!motion) return;
    let subscribed = true;
    let receivedEvent = false;
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (reduced) => {
      receivedEvent = true;
      setAllowed(!reduced);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (reduced) => {
        if (subscribed && !receivedEvent) setAllowed(!reduced);
      },
      () => {},
    );
    return () => {
      subscribed = false;
      subscription.remove();
    };
  }, [motion]);

  const animation = motion && allowed ? animated[expression] : undefined;
  return (
    <Image
      source={animation ?? assets[expression]}
      useAppleWebpCodec={false}
      autoplay={animation !== undefined}
      style={{ width: size, height: size, flexShrink: 0 }}
      accessible={false}
      contentFit="contain"
      testID={`pebble-${expression}`}
    />
  );
}
