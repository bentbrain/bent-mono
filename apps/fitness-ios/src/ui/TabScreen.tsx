import { useHeaderHeight } from "@react-navigation/elements";
import { useNavigation, useTheme } from "@react-navigation/native";
import type { ParamListBase } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import type { KetExpression } from "@bent/fitness-contracts/ket";
import { useLayoutEffect, useRef, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { View } from "react-native";
import { Ket } from "./Ket";
import { Screen } from "./Layout";
import { AppText } from "./Text";
import { cn } from "./typography";

function PageTitle({
  title,
  expression,
  compact = false,
  motion = true,
}: {
  title: string;
  expression?: KetExpression;
  compact?: boolean;
  motion?: boolean;
}) {
  return (
    <View
      className={cn("flex-row items-center", compact ? "gap-1" : "gap-2.5")}
      testID={compact ? "compact-page-title" : "page-title"}
    >
      <Ket expression={expression} motion={motion} continuous size={compact ? 24 : 48} />
      <AppText
        textRole={compact ? "headline" : "display"}
        weight="bold"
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
  ...props
}: Omit<ComponentProps<typeof Screen>, "onScroll" | "scrollEventThrottle"> & {
  title: string;
  expression?: KetExpression;
  subtitle?: ReactNode;
}) {
  const navigation = useNavigation<NativeStackNavigationProp<ParamListBase>>();
  const headerHeight = useHeaderHeight();
  const { colors } = useTheme();
  const offset = useRef(-Infinity);
  const titleBottom = useRef(Infinity);
  const [compact, setCompact] = useState(false);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerTitle: compact ? () => <PageTitle title={title} expression={expression} compact /> : "",
      headerStyle: compact ? { backgroundColor: colors.background } : undefined,
    });
  }, [navigation, compact, title, expression, colors.background]);

  function updateTitle() {
    // The transparent native header covers the first headerHeight points of the scroll view.
    setCompact(offset.current + headerHeight >= titleBottom.current);
  }

  return (
    <Screen
      {...props}
      scrollEventThrottle={32}
      onScroll={({ nativeEvent }) => {
        offset.current = nativeEvent.contentOffset.y;
        updateTitle();
      }}
    >
      <View
        className="gap-1"
        onLayout={({ nativeEvent: { layout } }) => {
          titleBottom.current = layout.y + layout.height;
          updateTitle();
        }}
      >
        <PageTitle title={title} expression={expression} motion={!compact} />
        {subtitle}
      </View>
      {children}
    </Screen>
  );
}
