import { Capsule } from "@expo/ui/swift-ui";
import { foregroundStyle, glassEffect } from "@expo/ui/swift-ui/modifiers";
import { useHeaderHeight } from "@react-navigation/elements";
import { useNavigation } from "@react-navigation/native";
import type { ParamListBase } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import type { KetExpression } from "@bent/fitness-contracts/ket";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ComponentProps, ReactNode, Ref } from "react";
import { Pressable, View } from "react-native";
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { SafeAreaListener } from "react-native-safe-area-context";
import { liquidGlass } from "./glass";
import { haptic } from "./haptics";
import { Ket } from "./Ket";
import { Screen } from "./Layout";
import type { ScrollHandle } from "./Layout";
import { AppText } from "./Text";
import { StyledHost } from "./host";
import { cn } from "./utils";

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === "function") return ref(value);
  if (ref) ref.current = value;
  return undefined;
}

function PageTitle({
  title,
  expression,
  compact = false,
  motion = true,
  onLayout,
  onPress,
}: {
  title: string;
  expression?: KetExpression;
  compact?: boolean;
  motion?: boolean;
  onLayout?: (event: LayoutChangeEvent) => void;
  onPress?: () => void;
}) {
  const [pressed, setPressed] = useState(false);

  if (compact && onPress) {
    return (
      <Pressable
        testID="compact-page-title"
        accessible={false}
        hitSlop={8}
        onPress={onPress}
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        className={cn(
          "relative flex-row items-center gap-1.5 rounded-full",
          liquidGlass ? "h-11 px-4" : "h-8 px-2",
          pressed && "opacity-70",
        )}
      >
        {liquidGlass ? (
          <StyledHost className="absolute inset-0" pointerEvents="none" ignoreSafeArea="all">
            <Capsule
              modifiers={[
                foregroundStyle("transparent"),
                glassEffect({ glass: { variant: "regular" }, shape: "capsule" }),
              ]}
            />
          </StyledHost>
        ) : null}
        <Ket expression={expression} motion={motion} continuous size={24} />
        <Pressable
          accessible
          accessibilityRole="button"
          accessibilityLabel={title}
          accessibilityHint="Scrolls to the top"
          hitSlop={8}
          onPress={onPress}
          onAccessibilityTap={onPress}
          onPressIn={() => setPressed(true)}
          onPressOut={() => setPressed(false)}
          className="shrink"
        >
          <AppText textRole="headline" weight="bold" className="shrink" numberOfLines={1}>
            {title}
          </AppText>
        </Pressable>
      </Pressable>
    );
  }

  return (
    <View
      className={cn("flex-row items-center", compact ? "gap-1" : "gap-2.5")}
      testID={compact ? "compact-page-title" : "page-title"}
      onLayout={onLayout}
    >
      <Ket expression={expression} motion={motion} continuous size={compact ? 24 : 48} />
      <AppText
        textRole={compact ? "headline" : "largeTitle"}
        weight={compact ? "bold" : "heavy"}
        accessibilityRole="header"
        className="shrink"
        numberOfLines={compact ? 1 : undefined}
      >
        {title}
      </AppText>
    </View>
  );
}

/** The root of a tab swaps its scrolling title for a compact native bar title. */
export function TabScreen({
  title,
  expression,
  subtitle,
  children,
  scrollRef,
  ...props
}: Omit<
  ComponentProps<typeof Screen>,
  | "onScroll"
  | "scrollEventThrottle"
  | "onScrollBeginDrag"
  | "onScrollEndDrag"
  | "onMomentumScrollEnd"
  | "scrollToOverflowEnabled"
> & {
  title: string;
  expression?: KetExpression;
  subtitle?: ReactNode;
}) {
  const navigation = useNavigation<NativeStackNavigationProp<ParamListBase>>();
  const headerHeight = useHeaderHeight();
  const scroll = useRef<ScrollHandle>(null);
  const attachedRef = useRef<{ ref: Ref<ScrollHandle> | undefined; cleanup?: () => void } | null>(null);
  const safeAreaTop = useRef<number | null>(null);
  const contentInsetTop = useRef(props.contentInset?.top ?? 0);
  const offset = useRef(-Infinity);
  const titleGroupTop = useRef(Infinity);
  const titleBottom = useRef(Infinity);
  const [compact, setCompact] = useState(false);

  const setScrollRef = useCallback(
    (node: ScrollHandle | null) => {
      const detach = () => {
        const previous = attachedRef.current;
        if (!previous) return;
        attachedRef.current = null;
        scroll.current = null;
        if (previous.cleanup) previous.cleanup();
        else assignRef(previous.ref, null);
      };

      detach();
      if (!node) return;

      scroll.current = node;
      const cleanup = assignRef(scrollRef, node);
      attachedRef.current = {
        ref: scrollRef,
        cleanup: typeof cleanup === "function" ? cleanup : undefined,
      };
      return detach;
    },
    [scrollRef],
  );

  const updateTitle = useCallback(() => {
    const top = safeAreaTop.current ?? headerHeight;
    // The transparent native header covers the first `top` points of the scroll view.
    setCompact(offset.current + top >= titleGroupTop.current + titleBottom.current);
  }, [headerHeight]);

  useEffect(() => {
    if (!props.refreshing) contentInsetTop.current = props.contentInset?.top ?? 0;
  }, [props.refreshing, props.contentInset?.top]);

  useEffect(() => {
    updateTitle();
  }, [updateTitle]);

  const scrollToTop = useCallback(() => {
    haptic("selection");
    // UIKit's resting top offset is -adjustedContentInset.top (safeAreaInsets.top + contentInset.top).
    const topInset = (safeAreaTop.current ?? headerHeight) + contentInsetTop.current;
    scroll.current?.scrollTo({ y: -topInset, animated: true });
  }, [headerHeight]);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerTitle: compact
        ? () => <PageTitle title={title} expression={expression} compact onPress={scrollToTop} />
        : "",
    });
  }, [navigation, compact, title, expression, scrollToTop]);

  function recordScroll({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) {
    offset.current = nativeEvent.contentOffset.y;
    contentInsetTop.current = nativeEvent.contentInset.top;
    updateTitle();
  }

  return (
    <SafeAreaListener
      onChange={({ insets }) => {
        safeAreaTop.current = insets.top;
        updateTitle();
      }}
    >
      <Screen
        {...props}
        scrollRef={setScrollRef}
        scrollToOverflowEnabled
        scrollEventThrottle={32}
        onScroll={recordScroll}
        onScrollBeginDrag={recordScroll}
        onScrollEndDrag={recordScroll}
        onMomentumScrollEnd={recordScroll}
      >
        <View
          className="gap-1"
          onLayout={({ nativeEvent: { layout } }) => {
            titleGroupTop.current = layout.y;
            updateTitle();
          }}
        >
          <PageTitle
            title={title}
            expression={expression}
            motion={!compact}
            onLayout={({ nativeEvent: { layout } }) => {
              titleBottom.current = layout.y + layout.height;
              updateTitle();
            }}
          />
          {subtitle}
        </View>
        {children}
      </Screen>
    </SafeAreaListener>
  );
}
