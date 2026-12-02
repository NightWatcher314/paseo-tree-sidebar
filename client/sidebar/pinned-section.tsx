import { memo, useCallback, useMemo, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import {
  useAgent,
  useAgents,
  usePaseo,
  useTranslation,
  useWorkspace,
  useWorkspaces,
  type AgentRef,
  type PluginSidebarViewProps,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import type { SidebarGeometry, SidebarSettings } from "../../shared/sidebar-settings";
import { selectionColors, type Palette } from "../look";
import { ProviderMark, StatusMark, agentBucket, isAgentTurnActive, mostUrgent } from "../marks";
import { ContextMenuArea, type ContextMenuItem } from "./context-menu";
import { extText } from "./ext-strings";
import { runAiRetitle, useRetitleAvailable } from "../retitle";

const NEVER = () => false;

const visiblePinned = (w: PluginWorkspaceSnapshot) => !w.background && !w.archivingAt && w.pinnedAt !== null;

export const PinnedSection = memo(function PinnedSection({
  view,
  p,
  g,
  settings,
  resolveRootAgent,
  hasPendingPermission,
  onOpenContextMenu,
  renderTreeRow,
  topPins,
  setTopPinned,
}: {
  view: PluginSidebarViewProps;
  p: Palette;
  g: SidebarGeometry;
  settings: SidebarSettings;
  resolveRootAgent(workspaceKey: string): AgentRef | null;
  hasPendingPermission(ref: AgentRef): boolean;
  onOpenContextMenu(title: string, x: number, y: number, items: readonly ContextMenuItem[]): void;
  /** The tree's own row for this key, with the rows under it; null when the tree does not draw it
   *  (a hidden project, a session outside the tree), which falls back to a plain pinned row. */
  renderTreeRow?(nodeKey: string): ReactNode | null;
  /** Agent ref keys pinned here, oldest pin first (saved in the sidebar state). */
  topPins: readonly string[];
  setTopPinned(agentKeys: readonly string[], pinned: boolean): void;
}) {
  const show = settings.showPinnedSection;
  const pinnedRefs = useWorkspaces({
    where: show ? visiblePinned : NEVER,
    orderBy: ["pinnedAt", "desc"],
  });
  // Agents pinned by this sidebar, newest pin first; a pin whose agent is gone shows nothing.
  const pinOrder = useMemo(() => new Map(topPins.map((key, i) => [key, i] as const)), [topPins]);
  const wherePinnedAgent = useCallback(
    (a: PluginAgentSnapshot) => !a.background && pinOrder.has(a.ref.key),
    [pinOrder],
  );
  const pinnedAgents = [...useAgents({ where: show ? wherePinnedAgent : NEVER })].sort(
    (a, b) => (pinOrder.get(b.key) ?? 0) - (pinOrder.get(a.key) ?? 0),
  );
  const pinnedAgentKeys = new Set(pinnedAgents.map((ref) => ref.key));
  // A workspace pinned before pins moved to agents, unless its row's agent is pinned itself.
  const legacy = pinnedRefs.filter((ref) => {
    const root = resolveRootAgent(ref.key);
    return !root || !pinnedAgentKeys.has(root.key);
  });

  if (!show || (legacy.length === 0 && pinnedAgents.length === 0)) return null;

  return (
    <View
      style={{
        paddingBottom: 6,
        marginBottom: Math.max(4, g.projectBlockGap - 2),
        borderBottomWidth: 1,
        borderBottomColor: p.guide,
      }}
    >
      {pinnedAgents.map((ref) => (
        <PinnedAgentRow
          key={ref.key}
          renderTreeRow={renderTreeRow}
          agentRef={ref}
          resolveRootAgent={resolveRootAgent}
          view={view}
          p={p}
          g={g}
          settings={settings}
          hasPendingPermission={hasPendingPermission}
          onOpenContextMenu={onOpenContextMenu}
          setTopPinned={setTopPinned}
        />
      ))}
      {legacy.map((ref) => renderTreeRow?.(ref.key) ?? (
        <PinnedRow
          key={ref.key}
          reference={ref}
          rootRef={resolveRootAgent(ref.key)}
          view={view}
          p={p}
          g={g}
          settings={settings}
          hasPendingPermission={hasPendingPermission}
          onOpenContextMenu={onOpenContextMenu}
          setTopPinned={setTopPinned}
        />
      ))}
    </View>
  );
});

type PinnedRowProps = {
  reference: WorkspaceRef;
  rootRef: AgentRef | null;
  /** Pinned on the agent (unpinning clears the agent's pin). "agent" reads as the agent's name;
   *  "carrier", the agent its workspace row stands for, reads as that row: workspace title first. */
  agentPinned?: false | "agent" | "carrier";
  view: PluginSidebarViewProps;
  p: Palette;
  g: SidebarGeometry;
  settings: SidebarSettings;
  hasPendingPermission(ref: AgentRef): boolean;
  onOpenContextMenu(title: string, x: number, y: number, items: readonly ContextMenuItem[]): void;
  setTopPinned(agentKeys: readonly string[], pinned: boolean): void;
};

/** An agent pinned by this sidebar, drawn as a pinned row of its workspace that opens it. */
function PinnedAgentRow({
  agentRef,
  resolveRootAgent,
  renderTreeRow,
  ...rest
}: Omit<PinnedRowProps, "reference" | "rootRef" | "agentPinned"> & {
  agentRef: AgentRef;
  resolveRootAgent(workspaceKey: string): AgentRef | null;
  renderTreeRow?(nodeKey: string): ReactNode | null;
}) {
  const workspace = useAgent(agentRef, (a) => a.workspace);
  if (!workspace) return null;
  // The agent whose row carries its workspace reads as that row does: workspace title first.
  const carrier = resolveRootAgent(workspace.key)?.key === agentRef.key;
  const treeRow = renderTreeRow?.(carrier ? workspace.key : agentRef.key);
  if (treeRow) return <>{treeRow}</>;
  return <PinnedRow reference={workspace} rootRef={agentRef} agentPinned={carrier ? "carrier" : "agent"} {...rest} />;
}

const PinnedRow = memo(function PinnedRow({
  reference,
  rootRef,
  agentPinned = false,
  view,
  p,
  g,
  settings,
  hasPendingPermission,
  onOpenContextMenu,
  setTopPinned,
}: PinnedRowProps) {
  const paseo = usePaseo();
  const toast = useToast();
  const { t: te } = useTranslation(extText);
  const retitleAvailable = useRetitleAvailable();
  const [hovered, setHovered] = useState(false);

  const ws = useWorkspace(reference, (w) => ({
    label: w.title ?? w.name,
    customTitle: w.title,
    pinned: w.pinnedAt !== null,
    projectName: w.projectDisplayName,
    directory: w.directory,
    indicator: w.indicator,
  }));

  const rootAgent = useAgent(rootRef ?? reference.key, (a) => ({
    provider: a.provider,
    title: a.title,
    activeTurn: isAgentTurnActive(a.status),
    bucket: agentBucket(a, hasPendingPermission(a.ref)),
  }));

  if (!ws) return null;
  const label =
    agentPinned === "agent"
      ? (rootAgent?.title ?? ws.label)
      : agentPinned === "carrier"
        ? (ws.customTitle ?? rootAgent?.title ?? ws.label)
        : ws.label;

  const activeAgent = view.active.agent?.key ?? null;
  const inWorkspace = view.active.workspace?.key === reference.key;
  const active = rootRef
    ? activeAgent
      ? activeAgent === rootRef.key
      : inWorkspace
    : inWorkspace && !activeAgent;
  const bucket = mostUrgent(ws.indicator, rootAgent?.bucket === "needs_input" ? "needs_input" : null);
  const sel = selectionColors(p, settings.selectionStyle);

  const openRow = () => {
    if (rootRef) view.navigation.openAgent(rootRef);
    else view.navigation.openWorkspace(reference);
  };

  const unpin = () => {
    const work: Promise<unknown>[] = [];
    if (agentPinned && rootRef) setTopPinned([rootRef.key], false);
    if (!agentPinned || ws.pinned) work.push(paseo.workspaces.ref(reference).setPinned(false));
    Promise.all(work).catch(() => toast.error(te("pinFailed")));
  };

  const buildMenuItems = (): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        id: "unpin",
        label: te("unpin"),
        icon: "PinOff",
        onPress: unpin,
      },
    ];
    if (retitleAvailable(reference.hostId)) {
      items.push({
        id: "ai-retitle",
        label: te("aiRetitle"),
        icon: "Sparkles",
        onPress: () => runAiRetitle(paseo, reference, rootRef?.id, toast, te),
      });
    }
    items.push(
      {
        id: "copy-path",
        label: te("copyPath"),
        icon: "Folder",
        separatorBefore: true,
        onPress: () => {
          copyText(ws.directory).then(() => toast.show(te("copiedPath"))).catch(() => toast.error(te("copyFailed")));
        },
      },
      {
        id: "copy-ref",
        label: te("copyRef"),
        icon: "Copy",
        onPress: () => {
          const text = rootRef ? `${label} (${rootRef.id})` : `${label} (${reference.id})`;
          copyText(text).then(() => toast.show(te("copiedRef"))).catch(() => toast.error(te("copyFailed")));
        },
      },
    );
    return items;
  };

  const twoLine = settings.rowLayout === "two-line";

  return (
    <ContextMenuArea
      onContextMenu={(x, y) => onOpenContextMenu(label, x, y, buildMenuItems())}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${te("pinnedTag")}: ${label}`}
        onPress={openRow}
        onLongPress={view.layout.compact ? () => onOpenContextMenu(label, 16, 16, buildMenuItems()) : undefined}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        style={({ pressed }) => ({
          minHeight: g.rowMinHeight,
          paddingVertical: g.rowPaddingY,
          paddingLeft: 10,
          paddingRight: 10,
          borderRadius: 7,
          marginBottom: g.rowGap,
          flexDirection: "row",
          alignItems: twoLine ? "flex-start" : "center",
          gap: 7,
          borderWidth: active && sel.borderColor !== "transparent" ? 1 : 0,
          borderColor: active ? sel.borderColor : "transparent",
          backgroundColor: active
            ? sel.backgroundColor
            : pressed
              ? p.pressed
              : hovered
                ? p.hover
                : "transparent",
        })}
      >
        {active && sel.barColor ? (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: 2,
              top: 5,
              bottom: 5,
              width: 3,
              borderRadius: 2,
              backgroundColor: sel.barColor,
            }}
          />
        ) : null}
        {rootRef && rootAgent?.provider ? (
          <ProviderMark provider={rootAgent.provider} p={p} />
        ) : (
          <View style={{ width: 16, height: g.titleLine, alignItems: "center", justifyContent: "center" }}>
            <Icon name="FolderGit2" size={14} color={p.muted} />
          </View>
        )}
        {twoLine ? (
          <View style={{ flex: 1, minWidth: 0, gap: g.lineGap }}>
            <View style={{ flexDirection: "row", alignItems: "center", minWidth: 0 }}>
              <Text
                numberOfLines={1}
                style={{
                  flex: 1,
                  minWidth: 0,
                  color: p.foreground,
                  fontSize: g.titleFontSize,
                  lineHeight: g.titleLine,
                  fontWeight: active && settings.boldActiveTitle ? "600" : "400",
                  opacity: hovered || active ? 1 : 0.82,
                }}
              >
                {label}
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: g.titleLine }}>
              <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6, overflow: "hidden" }}>
                {ws.projectName ? (
                  <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: p.muted, fontSize: 11, opacity: 0.78 }}>
                    {ws.projectName}
                  </Text>
                ) : null}
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                <Icon name="Pin" size={11} color={p.muted} />
                <StatusMark bucket={bucket} p={p} />
              </View>
            </View>
          </View>
        ) : (
          <>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text
                numberOfLines={1}
                style={{
                  color: p.foreground,
                  fontSize: g.titleFontSize,
                  lineHeight: g.titleLine,
                  fontWeight: active && settings.boldActiveTitle ? "600" : "400",
                  opacity: hovered || active ? 1 : 0.82,
                }}
              >
                {label}
              </Text>
            </View>
            {ws.projectName ? (
              <Text numberOfLines={1} style={{ maxWidth: 84, color: p.muted, fontSize: 11, opacity: 0.78 }}>
                {ws.projectName}
              </Text>
            ) : null}
            <Icon name="Pin" size={11} color={p.muted} />
            <StatusMark bucket={bucket} p={p} />
          </>
        )}
      </Pressable>
    </ContextMenuArea>
  );
});
