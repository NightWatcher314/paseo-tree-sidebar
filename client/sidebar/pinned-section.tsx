import { memo, useCallback, useMemo, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import {
  useAgent,
  usePaseo,
  useTranslation,
  useWorkspace,
  type AgentRef,
  type PluginSidebarViewProps,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import type { SidebarGeometry, SidebarSettings } from "../../shared/sidebar-settings";
import { isWorkspacePin } from "../../shared/pin-groups";
import type { buildPinLayout, PinItem } from "../../shared/pin-layout";
import { PinGroupBlock, type PinGroupControls } from "./pin-group";
import { pinMembersGroup } from "./use-sidebar-drag";
import { PinnedTreeRow } from "../tree/node";
import type { Ctx } from "../tree/context";
import { useKeyed, type KeyedStore } from "../keyed-store";
import { selectionColors, type Bucket, type Palette } from "../look";
import { ProviderMark, StatusMark } from "../marks";
import { ContextMenuArea, type ContextMenuItem } from "./context-menu";
import { extText } from "./ext-strings";
import { runAiRetitle } from "../retitle";
import { CardLine, CardTitle, RowCard, useRowCard } from "../tree/hover-card";
import { DragItem, useDragSource, ELBOW_PIN_HALF, ELBOW_PIN_HEIGHT, SOLID_PIN_SVG, SUB_LINE } from "../tree/row";

export const PinnedSection = memo(function PinnedSection({
  layout, ctx, pinnedCtx, activity, showDialog, edit,
}: PinGroupControls & {
  layout: ReturnType<typeof buildPinLayout>;
  pinnedCtx: Ctx;
}) {
  const { t } = useTranslation(extText);
  const { sections, loose } = layout;
  const ids = useMemo(() => sections.map(({ group }) => group.id), [sections]);
  const renderMember = useCallback((item: PinItem, groupId?: string) =>
    <PinMember key={item.key} item={item} groupId={groupId} ctx={ctx} pinnedCtx={pinnedCtx} />, [ctx, pinnedCtx]);
  if (!ctx.settings.showPinnedSection || (!loose.length && !sections.length)) return null;
  return (
    <View style={{ paddingBottom: 6, marginBottom: Math.max(4, ctx.g.projectBlockGap - 2), borderBottomWidth: 1, borderBottomColor: ctx.p.guide }}>
      {sections.map((section) => (
        <PinGroupBlock key={section.group.id} section={section} ids={ids} ctx={ctx} activity={activity}
          showDialog={showDialog} edit={edit} renderMember={renderMember} />
      ))}
      {sections.length && loose.length ? (
        <Text style={{ color: ctx.p.muted, fontSize: ctx.g.subFontSize, paddingHorizontal: 9, paddingVertical: 6 }}>{t("pinGroupLoose")}</Text>
      ) : null}
      {loose.map((item) => renderMember(item))}
    </View>
  );
});

const PinMember = memo(function PinMember({ item, groupId, ctx, pinnedCtx }: {
  item: PinItem;
  groupId?: string;
  ctx: Ctx;
  pinnedCtx: Ctx;
}) {
  const node = useKeyed(ctx.fullNodes, item.node.key);
  const pinDrag = useMemo(() => groupId && !ctx.compact && !ctx.selectionActive
    ? { ctx, target: { group: pinMembersGroup(groupId), key: item.key } }
    : undefined, [groupId, item.key, ctx]);
  const source = useDragSource(!node && pinDrag ? pinDrag.target : null, ctx);
  if (node) return <PinnedTreeRow node={node} pinDrag={pinDrag} ctx={pinnedCtx} />;
  const workspace = ctx.workspaceRefs.get(item.workspaceKey);
  if (!workspace) return null;
  const fallback = (
    <PinnedRow reference={workspace}
      rootRef={item.agentKey ? ctx.agentRefs.get(item.agentKey) ?? null : null}
      agentPinned={isWorkspacePin(item.key) ? false : item.node.kind === "workspace" ? "carrier" : "agent"}
      getView={ctx.getView} openWorkspaceRow={ctx.openWorkspaceRow} openAgentRow={ctx.openAgentRow}
      compact={ctx.compact} activeRow={ctx.activeRow} agentBuckets={ctx.agentBuckets}
      retitleAvailable={ctx.retitleAvailable} p={ctx.p} g={ctx.g} settings={ctx.settings}
      onOpenContextMenu={ctx.openContextMenu} setTopPinned={ctx.setTopPinned} guard={ctx.guard}
      choosePinGroup={ctx.choosePinGroup} forgetWorkspacePin={ctx.forgetWorkspacePin} pinKey={item.key}
    />
  );
  return pinDrag ? <DragItem ctx={ctx} target={pinDrag.target} inset={4}><View {...source}>{fallback}</View></DragItem> : fallback;
});

type PinnedRowProps = {
  pinKey: string;
  guard: Ctx["guard"];
  choosePinGroup: Ctx["choosePinGroup"];
  forgetWorkspacePin: Ctx["forgetWorkspacePin"];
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
  agentBuckets: KeyedStore<Bucket>;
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
}

const PinnedRow = memo(function PinnedRow(props: PinnedRowProps) {
  if (props.rootRef) return <PinnedRowWithAgent {...props} rootRef={props.rootRef} />;
  return <PinnedRowBody {...props} rootAgent={null} />;
});

function PinnedRowWithAgent(props: PinnedRowProps & { rootRef: AgentRef }) {
  const rootAgent = useAgent(props.rootRef, (a) => ({
    provider: a.provider,
    title: a.title,
  }));
  return <PinnedRowBody {...props} rootAgent={rootAgent} />;
}

function PinnedRowBody({
  reference,
  rootRef,
  agentPinned = false,
  pinKey, choosePinGroup, forgetWorkspacePin, guard,
  getView,
  openWorkspaceRow,
  openAgentRow,
  compact,
  activeRow,
  agentBuckets,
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
  const ownBucket = useKeyed(agentBuckets, rootRef?.key ?? "");

  if (!ws) return null;
  const label =
    agentPinned === "agent"
      ? (rootAgent?.title ?? ws.label)
      : agentPinned === "carrier"
        ? (ws.customTitle ?? rootAgent?.title ?? ws.label)
        : ws.label;

  const bucket = rootRef ? (ownBucket ?? "done") : ws.indicator;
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
    Promise.all(work).then(() => {
      if (ws.pinned) forgetWorkspacePin(reference.key);
    }).catch(() => toast.error(te("pinFailed")));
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
    items.push({ id: "pin-group", label: te("pinGroupChoose"), icon: "FolderInput", onPress: () => choosePinGroup(pinKey, label) });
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
        onPress={guard(openRow)}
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
