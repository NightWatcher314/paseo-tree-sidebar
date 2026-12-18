import type { PluginClientContext, PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { BackgroundWorkPanel } from "./client/background-work-panel";
import { NestedSidebar } from "./client/nested-sidebar";
import { sidebarText } from "./client/sidebar-strings";
import { SidebarSettingsScreen } from "./client/sidebar/settings-screen";
import { registerHostFont } from "./client/web";
import {
  OpenSettingsContext,
  SidebarViewContext,
  WorkspaceLayoutContext,
  extractOpenSettings,
  extractSidebarView,
  extractWorkspaceLayout,
} from "./client/workspace-layout";
import { registerWorktreeBadge } from "./client/worktree-badge-item";
import { backgroundWorkPanelIdentity, backgroundWorkPanelParams } from "./shared/background-work-log";

const SETTINGS_SCREEN_ID = "tree-sidebar-settings";

export default function contribute(client: PluginClientContext) {
  const workspaceLayout = extractWorkspaceLayout(client);
  const sidebarView = extractSidebarView(client);
  const openSettings = extractOpenSettings(client);
  const Sidebar =
    workspaceLayout || sidebarView || openSettings
      ? function TreeSidebarWithLayout(props: PluginSidebarViewProps) {
          return (
            <WorkspaceLayoutContext.Provider value={workspaceLayout}>
              <SidebarViewContext.Provider value={sidebarView}>
                <OpenSettingsContext.Provider value={openSettings}>
                  <NestedSidebar {...props} />
                </OpenSettingsContext.Provider>
              </SidebarViewContext.Provider>
            </WorkspaceLayoutContext.Provider>
          );
        }
      : NestedSidebar;
  const removeSidebar = client.addSidebarView({
    id: "tree-sidebar",
    title: "Tree Sidebar",
    description: sidebarText.message("viewDescription"),
    Component: Sidebar,
  });
  const removeSettings = client.addSettingsScreen({
    id: SETTINGS_SCREEN_ID,
    title: "Tree Sidebar",
    icon: "SlidersHorizontal",
    Component: SidebarSettingsScreen,
  });
  const removeBackgroundWorkPanel = client.addAgentPanel({
    id: "background-work",
    title: sidebarText.message("backgroundWorkPanelTitle"),
    icon: "Terminal",
    params: backgroundWorkPanelParams,
    identity: backgroundWorkPanelIdentity,
    minWidth: 320,
    Component: BackgroundWorkPanel,
  });
  // Paseo's own sidebar rows get the worktree badge too; a toggle in its Show menu.
  const removeWorktreeBadge = registerWorktreeBadge(client);
  // Global actions, shortcut, and Command Center entries (Paseo 0.21+).
  const cleanups: Array<() => void> = [];
  const keep = (cleanup: () => void | Promise<void>) => {
    cleanups.push(() => { void cleanup(); });
  };
  keep(
    client.addAction({
      id: "focus-search",
      title: sidebarText.message("focusSearchAction"),
      icon: "Search",
      context: "global",
    }),
  );
  keep(
    client.addKeybinding({
      id: "focus-search",
      action: "focus-search",
      combo: "Mod+Shift+F",
    }),
  );
  keep(
    client.addCommandCenterItem({
      id: "focus-search",
      action: "focus-search",
      keywords: ["search", "filter", "sidebar", "find"],
    }),
  );
  if (sidebarView) {
    keep(
      client.addAction({
        id: "toggle-sidebar",
        title: sidebarText.message("toggleSidebarAction"),
        icon: "PanelLeft",
        context: "global",
        run: () => sidebarView.toggle("tree-sidebar"),
      }),
    );
    keep(
      client.addCommandCenterItem({
        id: "toggle-sidebar",
        action: "toggle-sidebar",
        keywords: ["tree", "sidebar", "toggle", "default", "switch"],
      }),
    );
  }
  if (openSettings) {
    keep(
      client.addAction({
        id: "open-settings",
        title: sidebarText.message("openSettingsAction"),
        icon: "SlidersHorizontal",
        context: "global",
        run: () => openSettings(SETTINGS_SCREEN_ID),
      }),
    );
    keep(
      client.addCommandCenterItem({
        id: "open-settings",
        action: "open-settings",
        keywords: ["tree", "sidebar", "settings", "preferences", "options"],
      }),
    );
  }
  const removeHostFont = registerHostFont();
  return () => {
    removeHostFont?.();
    void removeSidebar();
    void removeSettings();
    void removeBackgroundWorkPanel();
    removeWorktreeBadge();
    for (const cleanup of cleanups) cleanup();
  };
}
