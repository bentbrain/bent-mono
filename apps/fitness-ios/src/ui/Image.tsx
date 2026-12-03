import { Image as ExpoImage } from "expo-image";
import type { ComponentProps } from "react";
import { useState } from "react";
import { View } from "react-native";
import { withUniwind } from "uniwind";
import { Skeleton } from "./Skeleton";
import { cn } from "./utils";

/** An expo-image view, sized and placed with classes. */
export const Image = withUniwind(ExpoImage);

type LoadingImageProps = Omit<ComponentProps<typeof Image>, "source" | "style"> & {
  source: { uri: string; headers?: Record<string, string> };
};

/**
 * An image with a skeleton in its place until it shows, or until it fails
 * to load and the frame's own background shows instead. `className` sizes
 * and places the frame, which the image fills. Each source gets a new
 * image view, so a replacement never shows the image before it.
 */
export function LoadingImage(props: LoadingImageProps) {
  const { uri, headers } = props.source;
  return <SourceImage key={JSON.stringify([uri, headers ?? {}])} {...props} />;
}

function SourceImage({ className, source, onLoad, onError, ...props }: LoadingImageProps) {
  const [settled, setSettled] = useState(false);
  return (
    <View data-slot="loading-image" className={cn("overflow-hidden", className)}>
      <Image
        {...props}
        source={source}
        className="size-full"
        onLoad={(event) => {
          setSettled(true);
          onLoad?.(event);
        }}
        onError={(event) => {
          setSettled(true);
          onError?.(event);
        }}
      />
      {settled ? null : <Skeleton className="absolute inset-0 rounded-none bg-foreground/10" />}
    </View>
  );
}
