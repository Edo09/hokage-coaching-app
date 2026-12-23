import React from "react";

import { CapsLabel, PosterText } from "@/src/components/ui/poster";
import { Pressable, View } from "@/src/tw";
import { cn } from "@/src/utils/cn";
import { accentRoom } from "@/src/utils/poster-line";

type SectionHeaderProps = {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
};

const TITLE_SIZE = 19;

// Dojo Poster section header: Anton title + red caps action label.
export function SectionHeader({ title, actionLabel, onAction, className }: SectionHeaderProps) {
  return (
    <View className={cn("flex-row items-baseline justify-between", className)}>
      <PosterText size={TITLE_SIZE}>{title}</PosterText>
      {actionLabel != null && onAction != null && (
        <Pressable onPress={onAction} accessibilityRole="button" hitSlop={8}>
          <CapsLabel size={10} className="text-brand-primary font-bold" style={accentRoom(TITLE_SIZE)}>
            {actionLabel}
          </CapsLabel>
        </Pressable>
      )}
    </View>
  );
}
