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
import { comparePinnedDesc } from "../../shared/sidebar-perf";
import { useKeyed, type KeyedStore } from "../keyed-store";
import { selectionColors, type Palette } from "../look";
import { ProviderMark, StatusMark, agentBucket, isAgentTurnActive, mostUrgent, workspaceIndicator } from "../marks";
import { ContextMenuArea, type ContextMenuItem } from "./context-menu";
import { extText } from "./ext-strings";
import { runAiRetitle } from "../retitle";
import { CardLine, CardTitle, RowCard, useRowCard } from "../tree/hover-card";
import { ELBOW_PIN_HALF, ELBOW_PIN_HEIGHT, SOLID_PIN_SVG, SUB_LINE } from "../tree/row";

const NEVER = () => false;

const visiblePinned = (w: PluginWorkspaceSnapshot) => !w.background && !w.archivingAt && w.pinnedAt !== null;

export const PinnedSection = memo(function PinnedSection({
  getView,
  openWorkspaceRow,
  openAgentRow,
  compact,
  activeRow,
  pendingPermissions,
  retitleAvailable,
  p,
  g,
  settings,
  resolveRootAgent,
  onOpenContextMenu,
  renderTreeRow,
  topPins,
  setTopPinned,
}: {
  getView(): PluginSidebarViewProps;
  openWorkspaceRow?(
    workspace: WorkspaceRef,
    rootAgent?: AgentRef | null,
    options?: { readonly allowLightweight?: boolean },
  ): void;
  openAgentRow?(agent: AgentRef): void;
  compact: boolean;
  activeRow: KeyedStore<boolean>;
  pendingPermissions: KeyedStore<boolean>;
  retitleAvailable(hostId: string | null | undefined): boolean;
  p: Palette;
  g: SidebarGeometry;
  settings: SidebarSettings;
  resolveRootAgent(workspaceKey: string): AgentRef | null;
  onOpenContextMenu(title: string, x: number, y: number, items: readonly ContextMenuItem[], details?: ReactNode): void;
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
    orderBy: comparePinnedDesc,
  });
  // Agents pinned by this sidebar, newest pin first; a pin whose agent is gone shows nothing.
  const pinOrder = useMemo(() => new Map(topPins.map((key, i) => [key, i] as const)), [topPins]);
  const wherePinnedAgent = useCallback(
    (a: PluginAgentSnapshot) => !a.background && pinOrder.has(a.ref.key),
    [pinOrder],
  );
  const pinnedAgents = [...useAgents({ where: show && topPins.length > 0 ? wherePinnedAgent : NEVER })].sort(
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
          getView={getView}
          openWorkspaceRow={openWorkspaceRow}
          openAgentRow={openAgentRow}
          compact={compact}
          activeRow={activeRow}
          pendingPermissions={pendingPermissions}
          retitleAvailable={retitleAvailable}
          p={p}
          g={g}
          settings={settings}
          onOpenContextMenu={onOpenContextMenu}
          setTopPinned={setTopPinned}
        />
      ))}
      {legacy.map((ref) => renderTreeRow?.(ref.key) ?? (
        <PinnedRow
          key={ref.key}
          reference={ref}
          rootRef={resolveRootAgent(ref.key)}
          getView={getView}
          openWorkspaceRow={openWorkspaceRow}
          openAgentRow={openAgentRow}
          compact={compact}
          activeRow={activeRow}
          pendingPermissions={pendingPermissions}
          retitleAvailable={retitleAvailable}
          p={p}
          g={g}
          settings={settings}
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
  getView(): PluginSidebarViewProps;
  openWorkspaceRow?(
    workspace: WorkspaceRef,
    rootAgent?: AgentRef | null,
    options?: { readonly allowLightweight?: boolean },
  ): void;
  openAgentRow?(agent: AgentRef): void;
  compact: boolean;
  activeRow: KeyedStore<boolean>;
  pendingPermissions: KeyedStore<boolean>;
  retitleAvailable(hostId: string | null | undefined): boolean;
  p: Palette;
  g: SidebarGeometry;
  settings: SidebarSettings;
  onOpenContextMenu(title: string, x: number, y: number, items: readonly ContextMenuItem[], details?: ReactNode): void;
  setTopPinned(agentKeys: readonly string[], pinned: boolean): void;
};

interface PinnedRootAgentSnapshot {
  readonly provider: string;
  readonly title: string | null;
  readonly activeTurn: boolean;
  readonly bucket: ReturnType<typeof agentBucket>;
}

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

const PinnedRow = memo(function PinnedRow(props: PinnedRowProps) {
  if (props.rootRef) return <PinnedRowWithAgent {...props} rootRef={props.rootRef} />;
  return <PinnedRowBody {...props} rootAgent={null} />;
});

function PinnedRowWithAgent(props: PinnedRowProps & { rootRef: AgentRef }) {
  const pendingPerm = useKeyed(props.pendingPermissions, props.rootRef.key) === true;
  const rootAgent = useAgent(props.rootRef, (a) => ({
    provider: a.provider,
    title: a.title,
    activeTurn: isAgentTurnActive(a.status),
    bucket: agentBucket(a, pendingPerm),
  }));
  return <PinnedRowBody {...props} rootAgent={rootAgent} />;
}

function PinnedRowBody({
  reference,
  rootRef,
  agentPinned = false,
  getView,
  openWorkspaceRow,
  openAgentRow,
  compact,
  activeRow,
  retitleAvailable,
  p,
  g,
  settings,
  onOpenContextMenu,
  setTopPinned,
  rootAgent,
}: PinnedRowProps & { rootAgent: PinnedRootAgentSnapshot | null }) {
  const paseo = usePaseo();
  const toast = useToast();
  const { t: te } = useTranslation(extText);
  const [hovered, setHovered] = useState(false);
  const [pinHovered, setPinHovered] = useState(false);
  const details = useRowCard(!compact && settings.rowLayout !== "single");

  const ws = useWorkspace(reference, (w) => ({
    label: w.title ?? w.name,
    customTitle: w.title,
    pinned: w.pinnedAt !== null,
    projectName: w.projectDisplayName,
    directory: w.directory,
    indicator: w.indicator,
  }));

  const activeSelf = useKeyed(activeRow, reference.key) === true;
  const activeRoot = useKeyed(activeRow, rootRef?.key ?? "") === true;
  const active = activeRoot || activeSelf;

  if (!ws) return null;
  const label =
    agentPinned === "agent"
      ? (rootAgent?.title ?? ws.label)
      : agentPinned === "carrier"
        ? (ws.customTitle ?? rootAgent?.title ?? ws.label)
        : ws.label;

  const bucket = mostUrgent(workspaceIndicator(ws.indicator, rootAgent?.bucket), rootAgent?.bucket === "needs_input" ? "needs_input" : null);
  const sel = selectionColors(p, settings.selectionStyle);
  const layout = settings.rowLayout;
  const mark =
    rootRef && rootAgent?.provider ? (
      <ProviderMark provider={rootAgent.provider} hostId={rootRef.hostId} p={p} />
    ) : (
      <View style={{ width: 16, height: g.titleLine, alignItems: "center", justifyContent: "center" }}>
        <Icon name="FolderGit2" size={14} color={p.muted} />
      </View>
    );

  const openRow = () => {
    if (agentPinned === "agent" && rootRef) {
      if (openAgentRow) openAgentRow(rootRef);
      else getView().navigation.openAgent(rootRef);
      return;
    }
    if (openWorkspaceRow) {
      openWorkspaceRow(reference, rootRef);
      return;
    }
    const nav = getView().navigation;
    if (rootRef) nav.openAgent(rootRef);
    else nav.openWorkspace(reference);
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

  const detailLines = (
    <>
      {ws.projectName ? <CardLine icon="Box" p={p}>{ws.projectName}</CardLine> : null}
      <CardLine icon="Folder" p={p}>{ws.directory}</CardLine>
    </>
  );

  return (
    <ContextMenuArea
      onContextMenu={(x, y) => onOpenContextMenu(label, x, y, buildMenuItems(), detailLines)}
    >
      <Pressable
        ref={details.ref}
        accessibilityRole="button"
        accessibilityLabel={`${te("pinnedTag")}: ${label}`}
        onPress={openRow}
        onLongPress={compact ? () => onOpenContextMenu(label, 16, 16, buildMenuItems(), detailLines) : undefined}
        onPressIn={compact ? undefined : details.close}
        onPointerEnter={
          compact
            ? undefined
            : () => {
                setHovered(true);
                details.open();
              }
        }
        onPointerLeave={
          compact
            ? undefined
            : () => {
                setHovered(false);
                setPinHovered(false);
                details.close();
              }
        }
        style={({ pressed }) => ({
          minHeight: g.rowMinHeight,
          paddingVertical: g.rowPaddingY,
          paddingLeft: g.slotX(0),
          paddingRight: 10,
          borderRadius: 7,
          marginBottom: g.rowGap,
          flexDirection: "row",
          alignItems: layout === "two-line" ? "flex-start" : "center",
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
        {compact ? (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: g.connectorX(0) - 8,
              top: Math.round(g.elbowY - ELBOW_PIN_HALF),
              width: 16,
              height: ELBOW_PIN_HEIGHT,
              alignItems: "center",
              justifyContent: "center",
              zIndex: 2,
            }}
          >
            <View style={{ transform: [{ translateY: 1 }] }}>
              <Icon icon={{ svg: SOLID_PIN_SVG }} size={12} color={p.accent} />
            </View>
          </View>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={te("unpin")}
            hitSlop={{ top: 4, bottom: 4, left: 4, right: 2 }}
            onPress={(e) => {
              e.stopPropagation();
              unpin();
            }}
            onHoverIn={() => setPinHovered(true)}
            onHoverOut={() => setPinHovered(false)}
            style={{
              position: "absolute",
              left: g.connectorX(0) - 8,
              top: Math.round(g.elbowY - ELBOW_PIN_HALF),
              width: 16,
              height: ELBOW_PIN_HEIGHT,
              borderRadius: 5,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: pinHovered && hovered ? p.pressed : "transparent",
              zIndex: 2,
            }}
          >
            <View pointerEvents="none" style={{ transform: [{ translateY: 1 }] }}>
              {pinHovered && hovered ? (
                <Icon name="PinOff" size={12} color={p.accent} />
              ) : (
                <Icon icon={{ svg: SOLID_PIN_SVG }} size={12} color={p.accent} />
              )}
            </View>
          </Pressable>
        )}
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
        {mark}
        <View style={{ flex: 1, minWidth: 0, gap: g.lineGap }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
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
            {ws.projectName && layout === "single" ? (
              <Text numberOfLines={1} style={{ maxWidth: 84, color: p.muted, fontSize: g.subFontSize ?? 11, opacity: 0.78 }}>
                {ws.projectName}
              </Text>
            ) : null}
            <StatusMark bucket={bucket} p={p} />
          </View>
          {ws.projectName && layout === "two-line" ? (
            <Text numberOfLines={1} style={{ color: p.muted, fontSize: g.subFontSize ?? 11, lineHeight: g.subLine ?? SUB_LINE, opacity: 0.78 }}>
              {ws.projectName}
            </Text>
          ) : null}
        </View>
      </Pressable>
      {details.anchor ? (
        <RowCard anchor={details.anchor} p={p}>
          <CardTitle mark={mark} title={label} p={p} />
          {ws.projectName ? <CardLine icon="Box" p={p}>{ws.projectName}</CardLine> : null}
          <CardLine icon="Folder" p={p}>{ws.directory}</CardLine>
        </RowCard>
      ) : null}
    </ContextMenuArea>
  );
}
