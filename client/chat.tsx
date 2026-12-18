// General: conversations that belong to no project. Paseo agents always run in a folder, so
// they run in one scratch folder on the daemon (~/.paseo-chat). That folder is a project like any
// other in the tree, named "General" (see `isChatProject` in the sidebar); until its first chat
// Paseo has no project for it, and this header stands in.
import { memo, useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import {
  useProjects,
  usePaseo,
  useRpc,
  useTranslation,
  type ProjectRef,
} from "@getpaseo/plugin/client";
import type { PluginProjectSnapshot } from "@getpaseo/plugin";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import type { SidebarGeometry } from "../shared/sidebar-settings";
import { ensureChatDir } from "../shared/chat/rpc";
import { chatText } from "./chat-strings";
import type { Palette } from "./look";

const NEVER = () => false;

/** The chat folder's absolute path on the daemon; created on first use unless `create` is false. */
export function useChatDir(create: boolean, settingsReady: boolean): string | null {
  const ensure = useRpc(ensureChatDir);
  const query = useQuery({
    queryKey: ["chat", "dir", create],
    // Wait for the saved toggle before the default could create a hidden folder.
    enabled: settingsReady,
    queryFn: () => ensure({ create }),
    staleTime: Infinity,
    retry: 2,
  });
  return query.data?.path ?? null;
}

/**
 * The General header before the chat folder is a Paseo project. Its first chat registers the
 * folder, the tree then draws General as a project, and this opens it for the new chat.
 */
export const GeneralPlaceholder = memo(function GeneralPlaceholder({
  chatDir,
  openProject,
  p,
  g,
}: {
  chatDir: string | null;
  openProject(ref: ProjectRef): void;
  p: Palette;
  g: SidebarGeometry;
}) {
  const paseo = usePaseo();
  const toast = useToast();
  const { t } = useTranslation(chatText);
  const [starting, setStarting] = useState(false);
  const whereProject = useCallback(
    (pr: PluginProjectSnapshot) => chatDir !== null && pr.rootPath === chatDir,
    [chatDir],
  );
  const project = useProjects({ where: chatDir !== null ? whereProject : NEVER })[0] ?? null;

  useEffect(() => {
    if (starting && project) {
      setStarting(false);
      openProject(project);
    }
  }, [starting, project, openProject]);

  if (project && !starting) return null;

  const start = () => {
    if (!chatDir || starting) return;
    setStarting(true);
    paseo.workspaces.open(chatDir).catch((error: unknown) => {
      setStarting(false);
      toast.error(error instanceof Error ? error.message : t("openFailed"));
    });
  };

  return (
    <View style={{ marginTop: g.projectBlockGap }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("newChat")}
        disabled={!chatDir || starting}
        onPress={start}
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
          minHeight: g.rowMinHeight,
          paddingVertical: g.rowPaddingY,
          paddingLeft: g.x0 - 8,
          paddingRight: 8,
          borderRadius: 7,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          backgroundColor: pressed ? p.pressed : hovered ? p.hover : "transparent",
        })}
      >
        <View style={{ width: 16, height: 16, alignItems: "center", justifyContent: "center" }}>
          <Icon name="MessagesSquare" size={13} color={p.muted} />
        </View>
        <View style={{ flex: 1 }}>
          <Text numberOfLines={1} style={{ color: p.muted, fontSize: g.titleFontSize, fontWeight: "600" }}>
            {t("title")}
          </Text>
          <Text numberOfLines={1} style={{ color: p.muted, fontSize: 12 }}>
            {t("empty")}
          </Text>
        </View>
        {starting || !chatDir ? (
          <ActivityIndicator size="small" color={p.muted} />
        ) : (
          <Icon name="Plus" size={14} color={p.muted} />
        )}
      </Pressable>
    </View>
  );
});
