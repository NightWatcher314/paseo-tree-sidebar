import { createContext, useContext } from "react";

// Older Paseo hosts omit visible. Settings previews also run outside the sidebar.
export const SidebarVisible = createContext(true);

export function useSidebarVisible(): boolean {
  return useContext(SidebarVisible);
}
