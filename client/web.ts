import { Platform } from "react-native";
import { INTER_MEDIUM_WOFF2 } from "./fonts/inter-medium";

const FAMILY = "TreeSidebarInter";
export const HOST_FONT_FAMILY = Platform.OS === "web" ? `${FAMILY}, Inter, system-ui, sans-serif` : undefined;

type WebFonts = {
  FontFace?: new (name: string, source: string, descriptors: { weight: string; display: string }) => object;
  document?: { fonts?: Pick<Set<object>, "add" | "delete"> };
};

/** One face per plugin lifetime. The browser loads it only when a host heading appears. */
export function registerHostFont() {
  if (Platform.OS !== "web") return;
  const { FontFace, document } = globalThis as WebFonts;
  const fonts = document?.fonts;
  if (!FontFace || !fonts) return;
  const face = new FontFace(FAMILY, `url(data:font/woff2;base64,${INTER_MEDIUM_WOFF2})`, {
    weight: "500", display: "swap",
  });
  fonts.add(face);
  return () => { fonts.delete(face); };
}
