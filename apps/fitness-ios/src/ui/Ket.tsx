import { GLView as ExpoGLView } from "expo-gl";
import type { ExpoWebGLRenderingContext } from "expo-gl";
import { NavigationContext } from "@react-navigation/native";
import { useContext, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, AppState, useColorScheme, View } from "react-native";
import { withUniwind } from "uniwind";
import type { ReactNode } from "react";
import { createKetRenderer } from "@bent/fitness-contracts/ket-live";
import type { KetAppearance } from "@bent/fitness-contracts/ket-live";
import type { KetExpression } from "@bent/fitness-contracts/ket";
import { Image } from "./Image";
import { cn } from "./utils";

import neutral from "@bent/fitness-contracts/ket-assets/ket-default.png";
import nudge from "@bent/fitness-contracts/ket-assets/ket-nudge.png";
import focus from "@bent/fitness-contracts/ket-assets/ket-focus.png";
import rest from "@bent/fitness-contracts/ket-assets/ket-rest.png";
import wink from "@bent/fitness-contracts/ket-assets/ket-wink.png";
import celebrate from "@bent/fitness-contracts/ket-assets/ket-celebrate.png";
import neutralDark from "@bent/fitness-contracts/ket-assets/ket-default-dark.png";
import nudgeDark from "@bent/fitness-contracts/ket-assets/ket-nudge-dark.png";
import focusDark from "@bent/fitness-contracts/ket-assets/ket-focus-dark.png";
import restDark from "@bent/fitness-contracts/ket-assets/ket-rest-dark.png";
import winkDark from "@bent/fitness-contracts/ket-assets/ket-wink-dark.png";
import celebrateDark from "@bent/fitness-contracts/ket-assets/ket-celebrate-dark.png";

const GLView = withUniwind(ExpoGLView);

/** Ket's sizes in points, each with its size class. */
const sizes = {
  24: "size-6",
  28: "size-7",
  36: "size-9",
  40: "size-10",
  44: "size-11",
  48: "size-12",
  68: "size-17",
  104: "size-26",
  112: "size-28",
  148: "size-37",
} as const;
export type KetSize = keyof typeof sizes;

const assets: Record<KetAppearance, Record<KetExpression, number>> = {
  light: { default: neutral, nudge, focus, rest, wink, celebrate },
  dark: {
    default: neutralDark,
    nudge: nudgeDark,
    focus: focusDark,
    rest: restDark,
    wink: winkDark,
    celebrate: celebrateDark,
  },
};

/** Decorative artwork. The surrounding labels carry the state and action. */
export function Ket({
  expression = "default",
  size = 28,
  motion = false,
  continuous = false,
  onInk = false,
}: {
  expression?: KetExpression;
  size?: KetSize;
  motion?: boolean;
  continuous?: boolean;
  /** Ket sits on an ink panel, so the dark artwork shows in both appearances. */
  onInk?: boolean;
}) {
  const scheme = useColorScheme();
  const appearance: KetAppearance = onInk || scheme === "dark" ? "dark" : "light";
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
      source={assets[appearance][expression]}
      className={cn("shrink-0", sizes[size])}
      accessible={false}
      contentFit="contain"
      testID={`ket-${expression}`}
    />
  );
  return motion && allowed ? (
    <LiveKet expression={expression} size={size} continuous={continuous} appearance={appearance}>
      {image}
    </LiveKet>
  ) : (
    image
  );
}

function LiveKet({
  expression,
  size,
  continuous,
  appearance,
  children,
}: {
  expression: KetExpression;
  size: KetSize;
  continuous: boolean;
  appearance: KetAppearance;
  children: ReactNode;
}) {
  const navigation = useContext(NavigationContext);
  const surface = useRef<ExpoGLView>(null);
  const look = useRef({ x: 0, y: 0 });
  const [context, setContext] = useState<ExpoWebGLRenderingContext>();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!context) return;
    const gl = context;
    let renderer: ReturnType<typeof createKetRenderer>;
    try {
      renderer = createKetRenderer(gl, expression, { exclusiveContext: true, continuous, appearance });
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
      // The surface is gone after unmount, taking its context with it, so
      // only a renderer replaced while the surface stays is disposed.
      // eslint-disable-next-line react-hooks/exhaustive-deps -- reads the surface as it is when the effect ends.
      if (surface.current) renderer.dispose();
    };
  }, [context, expression, continuous, appearance, navigation]);

  return (
    <View
      className={cn("shrink-0", sizes[size])}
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
        className="absolute inset-0"
        onContextCreate={setContext}
        testID={`ket-live-${expression}`}
      />
      {ready ? null : children}
    </View>
  );
}
