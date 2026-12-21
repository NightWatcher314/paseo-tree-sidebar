import type { PluginServerContext } from "@getpaseo/plugin/server";
import { sidebarSettings } from "./shared/sidebar-settings";
import { createLocalDaemonPool } from "./server/core/local-daemon";
import { registerArchiveUndo } from "./server/archive-undo";
import { registerLiveWorkspaces } from "./server/live-workspaces";
import { registerChat } from "./server/chat";
import { registerAgent } from "./server/agent";
import { registerProject } from "./server/project";
import { registerProjectActivity } from "./server/project-activity";
import { registerProjectOrder } from "./server/project-order";
import { registerRetitle } from "./server/retitle";
import { registerTitleFollow } from "./server/title-follow";
import { registerSidebarState } from "./server/sidebar-state";

export default function contribute(server: PluginServerContext) {
  const daemon = createLocalDaemonPool();
  server.registerSettings(sidebarSettings);
  registerChat(server);
  registerArchiveUndo(server, daemon);
  registerLiveWorkspaces(server, daemon);
  registerAgent(server, daemon);
  registerProject(server, daemon);
  const stopProjectActivity = registerProjectActivity(server);
  registerProjectOrder(server);
  registerRetitle(server);
  const stopTitleFollow = registerTitleFollow(server, daemon);
  registerSidebarState(server);
  return () => {
    stopTitleFollow();
    stopProjectActivity();
    void daemon.stop();
  };
}
