import { settingsRpc } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { NestedSidebar } from "./client/nested-sidebar";
import { sidebarText } from "./client/sidebar-strings";
import { SidebarSettingsScreen } from "./client/sidebar/settings-screen";
import { registerWorktreeBadge } from "./client/worktree-badge-item";
import { extText } from "./client/sidebar/ext-strings";
import { patchSidebarSetting, sidebarSettings } from "./shared/sidebar-settings";

const sidebarSettingsRpc = settingsRpc(sidebarSettings.id);

export default function contribute(client: PluginClientContext) {
  const removeSidebar = client.addSidebarView({
    id: "tree-sidebar",
    title: "Tree Sidebar",
    description: sidebarText.message("viewDescription"),
    Component: NestedSidebar,
  });
  const removeSettings = client.addSettingsScreen({
    id: "tree-sidebar-settings",
    title: "Tree Sidebar",
    icon: "SlidersHorizontal",
    Component: SidebarSettingsScreen,
  });
  const removeGroupingCommand = client.addCommandCenterItem({
    id: "toggle-workspace-grouping",
    title: extText.message("toggleWorkspaceGrouping"),
    icon: "Layers",
    context: "global",
    async onSelect({ rpc }) {
      const current = await rpc(sidebarSettingsRpc.read, {});
      if (current.status !== "ready") throw new Error(current.error);
      const settings = sidebarSettings.schema.parse(current.values);
      const result = await rpc(sidebarSettingsRpc.write, {
        revision: current.revision,
        values: patchSidebarSetting(settings, "groupByWorkspace", !settings.groupByWorkspace),
      });
      if (result.status !== "saved") throw new Error(result.error);
    },
  });
  // Paseo's own sidebar rows get the worktree badge too; a toggle in its Show menu.
  const removeWorktreeBadge = registerWorktreeBadge(client);
  return () => {
    void removeSidebar();
    void removeSettings();
    void removeGroupingCommand();
    removeWorktreeBadge();
  };
}
