import { Capsule, Host } from "@expo/ui/swift-ui";
import { foregroundStyle, glassEffect } from "@expo/ui/swift-ui/modifiers";
import { useHeaderHeight } from "@react-navigation/elements";
import { useNavigation } from "@react-navigation/native";
import type { ParamListBase } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import type { KetExpression } from "@bent/fitness-contracts/ket";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ComponentProps, ReactNode, Ref } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { liquidGlass } from "./glass";
import { haptic } from "./haptics";
import { Ket } from "./Ket";
import { Screen } from "./Layout";
import type { ScrollHandle } from "./Layout";
import { AppText } from "./Text";
import { cn } from "./typography";

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === "function") ref(value);
  else if (ref) ref.current = value;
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
  const content = (
    <>
      <Ket expression={expression} motion={motion} continuous size={compact ? 24 : 48} />
      <AppText
        textRole={compact ? "headline" : "display"}
        weight="bold"
        accessibilityRole="header"
        accessibilityHint={onPress ? "Scrolls to the top" : undefined}
        accessibilityActions={onPress ? [{ name: "activate", label: "Scroll to top" }] : undefined}
        onAccessibilityAction={
          onPress
            ? ({ nativeEvent }) => {
                if (nativeEvent.actionName === "activate") onPress();
              }
            : undefined
        }
        className="shrink"
        numberOfLines={compact ? 1 : undefined}
      >
        {title}
      </AppText>
    </>
  );

  if (compact && onPress) {
    return (
      <Pressable
        testID="compact-page-title"
        accessible={false}
        hitSlop={8}
        onPress={onPress}
        className={cn(
          "relative flex-row items-center gap-1.5 rounded-full active:opacity-70",
          liquidGlass ? "h-9 px-3.5" : "h-8 px-2",
        )}
      >
        {liquidGlass ? (
          <Host style={StyleSheet.absoluteFill} pointerEvents="none" ignoreSafeArea="all">
            <Capsule
              modifiers={[
                foregroundStyle("transparent"),
                glassEffect({ glass: { variant: "regular" }, shape: "capsule" }),
              ]}
            />
          </Host>
        ) : null}
        {content}
      </Pressable>
    );
  }

  return (
    <View
      className={cn("flex-row items-center", compact ? "gap-1" : "gap-2.5")}
      testID={compact ? "compact-page-title" : "page-title"}
      onLayout={onLayout}
    >
      {content}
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
  "onScroll" | "scrollEventThrottle" | "onScrollEndDrag" | "onMomentumScrollEnd" | "scrollToOverflowEnabled"
> & {
  title: string;
  expression?: KetExpression;
  subtitle?: ReactNode;
}) {
  const navigation = useNavigation<NativeStackNavigationProp<ParamListBase>>();
  const headerHeight = useHeaderHeight();
  const scroll = useRef<ScrollHandle>(null);
  const offset = useRef(-Infinity);
  const titleGroupTop = useRef(Infinity);
  const titleBottom = useRef(Infinity);
  const [compact, setCompact] = useState(false);

  const setScrollRef = useCallback(
    (node: ScrollHandle | null) => {
      scroll.current = node;
      assignRef(scrollRef, node);
    },
    [scrollRef],
  );

  const scrollToTop = useCallback(() => {
    haptic("selection");
    scroll.current?.scrollTo({ y: -headerHeight, animated: true });
  }, [headerHeight]);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerTitle: compact
        ? () => <PageTitle title={title} expression={expression} compact onPress={scrollToTop} />
        : "",
    });
  }, [navigation, compact, title, expression, scrollToTop]);

  function updateTitle() {
    // The transparent native header covers the first headerHeight points of the scroll view.
    setCompact(offset.current + headerHeight >= titleGroupTop.current + titleBottom.current);
  }

  function recordScroll({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) {
    offset.current = nativeEvent.contentOffset.y;
    updateTitle();
  }

  return (
    <Screen
      {...props}
      scrollRef={setScrollRef}
      scrollToOverflowEnabled
      scrollEventThrottle={32}
      onScroll={recordScroll}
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
  );
}
