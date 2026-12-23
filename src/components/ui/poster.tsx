import React from "react";
import { Platform, type StyleProp, type TextStyle, type ViewStyle } from "react-native";

import { useColors } from "@/src/theme/colors";
import { Text, View } from "@/src/tw";
import { cn } from "@/src/utils/cn";
import { skewTransforms } from "@/src/utils/lean";
import { accentRoom, posterLineHeight } from "@/src/utils/poster-line";

/* Dojo Poster primitives — the skew/caps/dash language shared by every
   redesigned screen. Values from the design handoff README (exact). */

type SkewFillProps = {
  /** Skew angle in degrees (negative = leaning forward). */
  deg?: number;
  /** How the block looks: background, border. */
  className?: string;
  style?: StyleProp<ViewStyle>;
};

/**
 * A skewed block that fills its parent. It goes first, so what comes after
 * sits on it, upright. Always skew with this: Android draws no `skewX` (the
 * block comes out straight), so there two views add up to the same shape.
 * Buttons/segments/badges: -10°, FAB/day markers: -8°, chart bars: -6°.
 */
export function SkewFill({ deg = -10, className, style }: SkewFillProps) {
  if (Platform.OS !== "android") {
    return (
      <View
        className={cn("absolute inset-0", className)}
        style={[style, { transform: [{ skewX: `${deg}deg` }] }]}
      />
    );
  }
  const { outer, inner } = skewTransforms(deg);
  return (
    <View className="absolute inset-0" style={{ transform: outer }}>
      <View className={cn("flex-1", className)} style={[style, { transform: inner }]} />
    </View>
  );
}

type SkewedProps = {
  /** Skew angle in degrees (negative = leaning forward). */
  deg?: number;
  /** Size, padding and place of the whole piece. */
  className?: string;
  /** How the skewed block looks: background, border. */
  fillClassName?: string;
  /** Layout style for the upright content. */
  contentClassName?: string;
  children: React.ReactNode;
};

/** Skewed block with its text/icons upright on it. */
export function Skewed({ deg, className, fillClassName, contentClassName, children }: SkewedProps) {
  return (
    <View className={className}>
      <SkewFill deg={deg} className={fillClassName} />
      <View className={cn("flex-row items-center justify-center", contentClassName)}>{children}</View>
    </View>
  );
}

type CapsLabelProps = {
  /** Font size in px; letter-spacing derives from it. */
  size?: number;
  /** Letter-spacing in em (README label style: 0.08–0.18em). */
  em?: number;
  className?: string;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  children: React.ReactNode;
};

/**
 * Recurring caps label: Inter bold, uppercase, wide tracking.
 * Letter-spacing computed in px (RN has no em units).
 */
export function CapsLabel({
  size = 10,
  em = 0.14,
  className,
  style,
  numberOfLines,
  children,
}: CapsLabelProps) {
  return (
    <Text
      numberOfLines={numberOfLines}
      className={cn("font-bold uppercase text-content-secondary", className)}
      style={[{ fontSize: size, letterSpacing: size * em }, style]}
    >
      {children}
    </Text>
  );
}

/**
 * Anton display text — poster titles and large numerals. Always uppercase,
 * tight line-height (README: 0.95–1.05), optional tabular numerals.
 * In an `items-baseline` row, give the text beside a title the title's
 * `accentRoom` too: a phone leaves that padding out of a text's baseline, so
 * with only one of them padded they don't line up. Numerals have no accents
 * and get no room.
 */
export function PosterText({
  size,
  tabular = false,
  className,
  style,
  numberOfLines,
  adjustsFontSizeToFit,
  children,
}: {
  size: number;
  tabular?: boolean;
  className?: string;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  adjustsFontSizeToFit?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Text
      numberOfLines={numberOfLines}
      adjustsFontSizeToFit={adjustsFontSizeToFit}
      className={cn("font-anton uppercase text-content-primary", className)}
      style={[
        {
          fontSize: size,
          lineHeight: posterLineHeight(size),
          letterSpacing: size * 0.01,
        },
        tabular ? { fontVariant: ["tabular-nums"] } : accentRoom(size),
        style,
      ]}
    >
      {children}
    </Text>
  );
}

/** Red dash (22×3) + caps label — sits under every screen title. */
export function DashLabel({ children, className }: { children: React.ReactNode; className?: string }) {
  const colors = useColors();
  return (
    <View className={cn("flex-row items-center gap-2", className)}>
      <View style={{ width: 22, height: 3, backgroundColor: colors.brandPrimary }} />
      <CapsLabel size={11} em={0.18}>
        {children}
      </CapsLabel>
    </View>
  );
}
