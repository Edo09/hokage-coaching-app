import React from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Polygon, Rect, Stop } from "react-native-svg";

import { useColors } from "@/src/theme/colors";
import { useThemeScheme } from "@/src/theme/theme-store";
import { View } from "@/src/tw";
import { cn } from "@/src/utils/cn";
import { leaningPoints } from "@/src/utils/lean";

type HeaderPanelProps = {
  className?: string;
  children: React.ReactNode;
};

/**
 * The corner that the design's ghost covers (README: a ~220×300 block,
 * skewX(-18°), off the top right), px. Taller than the panel: its box clips it.
 */
const GHOST_W = 209;
const GHOST_H = 260;

/**
 * Dojo Poster page header: vertical surface→bg gradient, decorative leaning
 * ghost off the top-right corner, safe-area-aware padding.
 * Light scheme adds the specced 1px bottom hairline.
 */
export function HeaderPanel({ className, children }: HeaderPanelProps) {
  const colors = useColors();
  const scheme = useThemeScheme();
  const insets = useSafeAreaInsets();

  return (
    <View
      className={cn(scheme === "light" && "border-b border-border", className)}
      style={{ paddingTop: insets.top + 16, paddingHorizontal: 20, paddingBottom: 18 }}
    >
      {/* A box without padding for the drawings: straight inside the panel, a
          phone measures "100%" without the panel's padding. It clips them, not
          the panel: once a view loses its border (light → dark), Android stops
          clipping it. */}
      <View pointerEvents="none" className="absolute inset-0 overflow-hidden">
        <Svg width="100%" height="100%" preserveAspectRatio="none">
          <Defs>
            <LinearGradient id="hp-grad" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={colors.headerGradFrom} />
              <Stop offset="1" stopColor={colors.headerGradTo} />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill="url(#hp-grad)" />
        </Svg>
        <Svg width={GHOST_W} height={GHOST_H} style={{ position: "absolute", top: 0, right: 0 }}>
          <Polygon points={leaningPoints(0, GHOST_W, GHOST_H)} fill={colors.skewGhost} />
        </Svg>
      </View>
      {children}
    </View>
  );
}
