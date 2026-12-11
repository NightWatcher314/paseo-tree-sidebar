import type { PluginClientContext, PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { BackgroundWorkPanel } from "./client/background-work-panel";
import { NestedSidebar } from "./client/nested-sidebar";
import { sidebarText } from "./client/sidebar-strings";
import { SidebarSettingsScreen } from "./client/sidebar/settings-screen";
import {
  OpenPanelContext,
  SidebarViewContext,
  WorkspaceLayoutContext,
  extractOpenPanel,
  extractSidebarView,
  extractWorkspaceLayout,
} from "./client/workspace-layout";
import { registerWorktreeBadge } from "./client/worktree-badge-item";
import { backgroundWorkPanelIdentity, backgroundWorkPanelParams } from "./shared/background-work-log";

export default function contribute(client: PluginClientContext) {
  const workspaceLayout = extractWorkspaceLayout(client);
  const openPanel = extractOpenPanel(client);
  const sidebarView = extractSidebarView(client);
  const Sidebar =
    workspaceLayout || openPanel || sidebarView
      ? function TreeSidebarWithLayout(props: PluginSidebarViewProps) {
          return (
            <WorkspaceLayoutContext.Provider value={workspaceLayout}>
              <OpenPanelContext.Provider value={openPanel}>
                <SidebarViewContext.Provider value={sidebarView}>
                  <NestedSidebar {...props} />
                </SidebarViewContext.Provider>
              </OpenPanelContext.Provider>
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
    id: "tree-sidebar-settings",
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
  // Global action + default shortcut to jump straight into sidebar search (Paseo 0.20+; optional on older hosts).
  const actionCleanups: Array<() => void> = [];
  if (typeof client.addAction === "function") {
    try {
      const cleanup = client.addAction({
        id: "focus-search",
        title: sidebarText.message("focusSearchAction"),
        icon: "Search",
        context: "global",
      });
      actionCleanups.push(() => { void cleanup(); });
      if (typeof client.addKeybinding === "function") {
        const kbCleanup = client.addKeybinding({
          id: "focus-search",
          action: "focus-search",
          combo: "Mod+Shift+F",
        });
        actionCleanups.push(() => { void kbCleanup(); });
      }
      if (typeof client.addCommandCenterItem === "function") {
        const ccCleanup = client.addCommandCenterItem({
          id: "focus-search",
          action: "focus-search",
          keywords: ["search", "filter", "sidebar", "find"],
        });
        actionCleanups.push(() => { void ccCleanup(); });
      }
      if (sidebarView) {
        const toggleCleanup = client.addAction({
          id: "toggle-sidebar",
          title: sidebarText.message("toggleSidebarAction"),
          icon: "PanelLeft",
          context: "global",
          run: () => sidebarView.toggle("tree-sidebar"),
        });
        actionCleanups.push(() => { void toggleCleanup(); });
        if (typeof client.addCommandCenterItem === "function") {
          const toggleCcCleanup = client.addCommandCenterItem({
            id: "toggle-sidebar",
            action: "toggle-sidebar",
            keywords: ["tree", "sidebar", "toggle", "default", "switch"],
          });
          actionCleanups.push(() => { void toggleCcCleanup(); });
        }
      }
    } catch {
      // Optional on hosts that do not support plugin actions.
    }
  }
  return () => {
    void removeSidebar();
    void removeSettings();
    void removeBackgroundWorkPanel();
    removeWorktreeBadge();
    for (const cleanup of actionCleanups) cleanup();
  };
}
