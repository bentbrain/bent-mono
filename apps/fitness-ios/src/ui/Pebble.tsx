import { Image } from "expo-image";
import { GLView } from "expo-gl";
import type { ExpoWebGLRenderingContext } from "expo-gl";
import { NavigationContext } from "@react-navigation/native";
import { useContext, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, AppState, StyleSheet, View } from "react-native";
import type { ReactNode } from "react";
import { createPebbleRenderer } from "@bent/fitness-contracts/pebble-live";
import type { PebbleExpression } from "@bent/fitness-contracts/pebble";

import neutral from "@bent/fitness-contracts/pebble-assets/pebble-default.png";
import nudge from "@bent/fitness-contracts/pebble-assets/pebble-nudge.png";
import focus from "@bent/fitness-contracts/pebble-assets/pebble-focus.png";
import rest from "@bent/fitness-contracts/pebble-assets/pebble-rest.png";
import wink from "@bent/fitness-contracts/pebble-assets/pebble-wink.png";
import celebrate from "@bent/fitness-contracts/pebble-assets/pebble-celebrate.png";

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

  const image = (
    <Image
      source={assets[expression]}
      style={{ width: size, height: size, flexShrink: 0 }}
      accessible={false}
      contentFit="contain"
      testID={`pebble-${expression}`}
    />
  );
  return motion && allowed ? (
    <LivePebble expression={expression} size={size}>
      {image}
    </LivePebble>
  ) : (
    image
  );
}

function LivePebble({
  expression,
  size,
  children,
}: {
  expression: PebbleExpression;
  size: number;
  children: ReactNode;
}) {
  const navigation = useContext(NavigationContext);
  const surface = useRef<GLView>(null);
  const look = useRef({ x: 0, y: 0 });
  const [context, setContext] = useState<ExpoWebGLRenderingContext>();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!context) return;
    const gl = context;
    let renderer: ReturnType<typeof createPebbleRenderer>;
    try {
      renderer = createPebbleRenderer(gl, expression, { exclusiveContext: true });
    } catch {
      setReady(false);
      return;
    }
    let frame: number | undefined;
    let start = 0;
    let last = -Infinity;

    function pause() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
    }
    function paint(now: number) {
      if (now - last >= 30) {
        renderer.draw((now - start) / 1000, look.current);
        gl.endFrameEXP();
        last = now;
      }
      frame = requestAnimationFrame(paint);
    }
    function updateActivity() {
      const visible = AppState.currentState === "active" && (navigation?.isFocused() ?? true);
      if (!visible) pause();
      else if (frame === undefined) {
        start = performance.now();
        last = -Infinity;
        renderer.draw(0, look.current);
        gl.endFrameEXP();
        if (gl.getError() !== gl.NO_ERROR) {
          setReady(false);
          return;
        }
        setReady(true);
        frame = requestAnimationFrame(paint);
      }
    }
    const state = AppState.addEventListener("change", updateActivity);
    const focus = navigation?.addListener("focus", updateActivity);
    const blur = navigation?.addListener("blur", updateActivity);
    updateActivity();
    return () => {
      pause();
      state.remove();
      focus?.();
      blur?.();
      if (surface.current) renderer.dispose();
    };
  }, [context, expression, navigation]);

  return (
    <View
      style={{ width: size, height: size, flexShrink: 0 }}
      accessible={false}
      onTouchMove={(event) => {
        const { locationX, locationY } = event.nativeEvent;
        look.current = { x: (2 * locationX) / size - 1, y: (2 * locationY) / size - 1 };
      }}
      onTouchEnd={() => {
        look.current = { x: 0, y: 0 };
      }}
      onTouchCancel={() => {
        look.current = { x: 0, y: 0 };
      }}
    >
      <GLView
        ref={surface}
        style={StyleSheet.absoluteFill}
        onContextCreate={setContext}
        testID={`pebble-live-${expression}`}
      />
      {ready ? null : children}
    </View>
  );
}
