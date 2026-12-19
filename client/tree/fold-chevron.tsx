import { Platform, View, type ViewStyle } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useReduceMotion } from "../marks";

const TURN_MS = 150;

/** One right-pointing chevron that turns down when open; on web the turn is animated. */
export function FoldChevron({ open, size, color }: { open: boolean; size: number; color: string }) {
  const reduceMotion = useReduceMotion();
  const style = {
    transform: [{ rotate: open ? "90deg" : "0deg" }],
    ...(Platform.OS === "web" && !reduceMotion ? { transition: `transform ${TURN_MS}ms ease-out` } : null),
  } as ViewStyle;
  return (
    <View style={style}>
      <Icon name="ChevronRight" size={size} color={color} />
    </View>
  );
}
