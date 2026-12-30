import { useMemo, useRef, useState, type PropsWithChildren } from "react";
import { Animated, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import { usePreferencesStore } from "../store/preferences";

type Props = PropsWithChildren<{ scrollY: Animated.Value; delay?: number }>;

/**
 * Reveals a section as it scrolls into view. Interpolations are memoized
 * (previously a fresh Animated.Value(1) and interpolation were allocated on
 * every render) and content already in the first viewport is never hidden.
 */
export function ScrollReveal({ children, scrollY, delay = 0 }: Props) {
  const [top, setTop] = useState<number | null>(null);
  const { height: viewportHeight } = useWindowDimensions();
  const motionStyle = usePreferencesStore((state) => state.motionStyle);
  const one = useRef(new Animated.Value(1)).current;

  const reveal = useMemo(() => {
    if (motionStyle === "off" || top === null || top < viewportHeight * 0.88) return one;
    const start = Math.max(0, top - viewportHeight * 0.92 + delay);
    const end = Math.max(start + 1, top - viewportHeight * 0.52 + delay);
    return scrollY.interpolate({ inputRange: [start, end], outputRange: [0, 1], extrapolate: "clamp" });
  }, [motionStyle, top, viewportHeight, delay, scrollY, one]);

  const animatedStyle = useMemo(() => {
    if (reveal === one) return { opacity: 1 as const };
    return {
      opacity: reveal,
      transform: [
        { translateY: reveal.interpolate({ inputRange: [0, 1], outputRange: [motionStyle === "subtle" ? 8 : 22, 0] }) },
        { scale: reveal.interpolate({ inputRange: [0, 1], outputRange: [0.985, 1] }) }
      ]
    };
  }, [reveal, one, motionStyle]);

  const onLayout = (event: LayoutChangeEvent) => {
    const y = event.nativeEvent.layout.y;
    setTop((prev) => (prev === null || Math.abs(prev - y) > 1 ? y : prev));
  };

  return <Animated.View onLayout={onLayout} style={animatedStyle}>{children}</Animated.View>;
}
