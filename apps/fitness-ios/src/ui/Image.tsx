import { Image as ExpoImage } from "expo-image";
import type { ComponentProps } from "react";
import { useState } from "react";
import { View } from "react-native";
import { withUniwind } from "uniwind";
import { Skeleton } from "./Skeleton";
import { cn } from "./utils";

/** An expo-image view, sized and placed with classes. */
export const Image = withUniwind(ExpoImage);

/**
 * An image with a skeleton in its place until it shows, or until it fails
 * to load and the frame's own background shows instead. `className` sizes
 * and places the frame, which the image fills.
 */
export function LoadingImage({
  className,
  source,
  onLoad,
  onError,
  ...props
}: Omit<ComponentProps<typeof Image>, "source" | "style"> & {
  source: { uri: string; headers?: Record<string, string> };
}) {
  // The address that finished loading, so a new address shows the skeleton again.
  const [settled, setSettled] = useState<string | null>(null);
  return (
    <View data-slot="loading-image" className={cn("overflow-hidden", className)}>
      <Image
        {...props}
        source={source}
        className="size-full"
        onLoad={(event) => {
          setSettled(source.uri);
          onLoad?.(event);
        }}
        onError={(event) => {
          setSettled(source.uri);
          onError?.(event);
        }}
      />
      {settled === source.uri ? null : <Skeleton className="bg-foreground/10 absolute inset-0 rounded-none" />}
    </View>
  );
}
