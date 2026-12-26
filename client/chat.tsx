import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getPaseoClient,
  useRpc,
  useTranslation,
  type ProjectRef,
} from "@getpaseo/plugin/client";
import { chatPathKey } from "../shared/chat/paths";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import type { SidebarGeometry } from "../shared/sidebar-settings";
import { ensureChatDir, remoteChatDir } from "../shared/chat/rpc";
import { chatText } from "./chat-strings";
import type { Palette } from "./look";

/** The chat folder's absolute path on the daemon; created on first use unless `create` is false. */
export function useChatDir(create: boolean, settingsReady: boolean): string | null {
  const ensure = useRpc(ensureChatDir);
  const query = useQuery({
    queryKey: ["chat", "dir", create],
    // Wait for the saved toggle before the default could create a hidden folder.
    enabled: settingsReady,
    queryFn: () => ensure({ create }),
    placeholderData: previous => create ? undefined : previous,
    staleTime: Infinity,
    retry: 2,
  });
  return query.data?.path ?? null;
}

const remoteKey = (hostId: string) => ["tree-sidebar", "chat", "dir", hostId] as const;

export function useChatDirs(
  ownHost: string | null, hostIds: readonly string[], online: ReadonlySet<string>,
  show: boolean, ready: boolean, visible: boolean,
) {
  const local = useChatDir(show, ready);
  const read = useRpc(remoteChatDir);
  const hosts = useMemo(() => ownHost ? hostIds.filter(id => id !== ownHost) : [], [ownHost, hostIds]);
  const results = useQueries({
    queries: hosts.map(hostId => ({
      queryKey: remoteKey(hostId),
      queryFn: () => read({ hostId, create: false }),
      enabled: ready && visible && online.has(hostId),
      staleTime: Infinity,
      retry: 1,
    })),
    combine: queries => queries.map(q => q.data),
  });
  return useMemo(() => {
    const dirs = new Map<string, string>();
    const available = new Set<string>();
    if (ownHost && local) {
      dirs.set(ownHost, chatPathKey(local));
      if (show) available.add(ownHost);
    }
    hosts.forEach((id, i) => {
      const result = results[i];
      if (result?.path) dirs.set(id, chatPathKey(result.path));
      if (show && result && online.has(id)) available.add(id);
    });
    return { dirs, available, local };
  }, [ownHost, local, hosts, results, show, online]);
}

// Registration can unmount the placeholder before open() resolves. Follow the
// returned project on the originating host using the sidebar's existing refs.
export function useStartChat(ownHost: string | null, local: string | null, projects: readonly ProjectRef[],
  openProject: (ref: ProjectRef) => void) {
  const ensure = useRpc(remoteChatDir);
  const cache = useQueryClient();
  const [target, setTarget] = useState<{ hostId: string; id: string } | null>(null);
  useEffect(() => {
    if (!target) return;
    const project = projects.find(ref => ref.hostId === target.hostId && ref.id === target.id);
    if (project) {
      setTarget(null);
      openProject(project);
    }
  }, [target, projects, openProject]);
  return useCallback(async (hostId: string) => {
    let path = local;
    if (hostId !== ownHost) {
      const result = await ensure({ hostId, create: true });
      cache.setQueryData(remoteKey(hostId), result);
      path = result.path;
    }
    if (!path) throw new Error("General folder unavailable");
    const workspace = await getPaseoClient(hostId).workspaces.open(path);
    const id = workspace.current()?.projectId;
    if (!id) throw new Error("General project unavailable");
    setTarget({ hostId, id });
  }, [ownHost, local, ensure, cache]);
}

export const GeneralPlaceholder = memo(function GeneralPlaceholder({
  hostId, hostLabel, startChat, p, g,
}: {
  hostId: string;
  hostLabel: string | null;
  startChat(hostId: string): Promise<void>;
  p: Palette;
  g: SidebarGeometry;
}) {
  const toast = useToast();
  const { t } = useTranslation(chatText);
  const [starting, setStarting] = useState(false);
  const start = () => {
    if (starting) return;
    setStarting(true);
    startChat(hostId).catch((error: unknown) => {
      setStarting(false);
      toast.error(error instanceof Error ? error.message : t("openFailed"));
    });
  };

  return (
    <View style={{ marginTop: g.projectBlockGap }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("newChat")}
        disabled={starting}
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
            {t("title")}{hostLabel ? " · " + hostLabel : ""}
          </Text>
          <Text numberOfLines={1} style={{ color: p.muted, fontSize: 12 }}>
            {t("empty")}
          </Text>
        </View>
        {starting ? (
          <ActivityIndicator size="small" color={p.muted} />
        ) : (
          <Icon name="Plus" size={14} color={p.muted} />
        )}
      </Pressable>
    </View>
  );
});
